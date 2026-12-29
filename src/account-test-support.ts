// For the tests of a signed in terminal: a fake service with sessions, operations and approvals.
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { vi } from "vitest";
import type { CommandContext } from "./account/action";
import type { CommandIo } from "./commands/types";
import { fakeTools } from "./init-test-support";
import { captureIo, tempTree } from "./test-support";

export const API_URL = "https://media.example.com";
export const TOKEN = "dvt_cli_the-session";
export const APPROVAL = { id: "approval-1", url: "https://dash.example.com/auth/approve?id=approval-1", expiresAt: 1 };

export const done = (result: object) => ({ status: "done", result });
export const needsApproval = { status: "approval_required", approval: APPROVAL };
export const refused = (status: number, code: string, error = code) => Response.json({ error, code }, { status });

type Reply = object | Response | Error;

/** `replies`: what each operation answers, and `approval` the answers to that wait, in order. The last one repeats. */
export function fakeAccount(replies: Record<string, Reply | Reply[]> = {}) {
	const requests: Array<{ method: string; url: string; authorization: string | null; body: Record<string, unknown> }> =
		[];
	const queues = new Map(Object.entries(replies).map(([name, reply]) => [name, [reply].flat() as Reply[]]));
	const next = (name: string): Reply => {
		const queue = queues.get(name);
		if (!queue?.length) return refused(500, "unexpected", `Unexpected request: ${name}`);
		return (queue.length > 1 ? queue.shift() : queue[0]) as Reply;
	};
	const answer = async (input: string, init?: RequestInit) => {
		const request = new Request(input, init);
		const body = JSON.parse((await request.text()) || "{}");
		const { pathname } = new URL(request.url);
		requests.push({
			method: request.method,
			url: request.url,
			authorization: request.headers.get("Authorization"),
			body,
		});
		const isRun = pathname === "/v1/cli/run";
		const name = isRun ? (body.approval ? "approval" : body.operation) : `${request.method} ${pathname}`;
		const reply = next(name);
		if (reply instanceof Error) throw reply;
		return reply instanceof Response ? reply.clone() : Response.json(reply);
	};
	vi.stubGlobal("fetch", vi.fn(answer));
	const operations = () => requests.filter(({ url }) => url.endsWith("/run")).map(({ body }) => body);
	return { requests, operations };
}

interface Terminal {
	files?: Record<string, string>;
	tools?: ReturnType<typeof fakeTools>;
	isSignedIn?: boolean;
}

/** A terminal in a folder with those files. `run` runs one command, as `devultur` would. */
export async function terminal({ files = {}, tools = fakeTools(), isSignedIn = true }: Terminal = {}) {
	const root = await tempTree({ ".gitignore": "node_modules\n", ...files });
	const home = await tempTree({});
	const env = { DEVULTUR_API_URL: `${API_URL}/`, XDG_CONFIG_HOME: home };
	const sessionFile = join(home, "devultur/sessions.json");
	if (isSignedIn) {
		await mkdir(join(home, "devultur"));
		await writeFile(sessionFile, JSON.stringify({ [API_URL]: { token: TOKEN, expiresAt: 1 } }));
	}
	const context: CommandContext = { root, tools: tools.tools };
	type Runnable = { run(args: string[], io: CommandIo, context?: CommandContext): Promise<number> };
	const run = async (command: Runnable, ...args: string[]) => {
		const { io, lines, errors } = captureIo(env);
		const exitCode = await command.run(args, io, context);
		const [output, error] = [lines.join("\n"), errors.join("\n")];
		return { exitCode, output, error, all: `${output}\n${error}`, json: () => JSON.parse(output) };
	};
	return {
		...tools,
		root,
		env,
		run,
		sessionFile,
		file: (path: string) => readFile(join(root, path), "utf8"),
		modeOf: async (path: string) => (await stat(path)).mode & 0o777,
	};
}
