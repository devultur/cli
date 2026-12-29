// Support for the `init` tests: a fake machine (programs, browser, answers) and a fake service that connects and says
// whether it accepts the key.
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { vi } from "vitest";
import { runInitCommand } from "./commands/init";
import type { InitTools, RunOptions } from "./init/tools";
import { captureIo, tempTree } from "./test-support";

export const KEY = "dvt_test_the-key";
/** How the key ends up in its file. */
export const NOTE = "# DEVULTUR_SECRET = your Devultur API key, only for your server\n";
export const KEY_LINES = `${NOTE}DEVULTUR_SECRET=${KEY}\n`;

export const packageJson = (dependencies: Record<string, string>, more = {}) =>
	JSON.stringify({ name: "tienda-web", dependencies, ...more });

export const NEXT_APP = {
	"package.json": packageJson({ next: "16.0.0", react: "19.2.0" }),
	"tsconfig.json": "{}",
	"pnpm-lock.yaml": "",
	"app/layout.tsx": "",
	".gitignore": "node_modules",
};

export const CONNECTED = {
	status: "connected",
	key: KEY,
	keyName: "CLI sam@laptop",
	project: { name: "Tienda", slug: "tienda" },
};

/** What a program does. `stdout` is the part of `output` that a requested value takes. */
export type Program = (
	command: readonly string[],
	options: RunOptions,
) => { exitCode: number; output: string; stdout?: string };

const succeed: Program = () => ({ exitCode: 0, output: "" });
const GIT_FAILS = 128;

/** What git says with that folder's `.gitignore`: the last rule wins, and it doesn't read one that is a link. */
function isListed(folder: string, name: string): boolean {
	const path = join(folder, ".gitignore");
	if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) return false;
	const rules = readFileSync(path, "utf8").split(/\r?\n/);
	return rules.lastIndexOf(name) > rules.lastIndexOf(`!${name}`);
}

/** `isTracked` and `isIgnored`: what git knows about the key's file. `commands` has the other programs. */
export function fakeTools({
	program = succeed,
	isTracked = false,
	isIgnored = false,
	doesGitAnswer = true,
	isInteractive = true,
	answer = true,
} = {}) {
	const commands: Array<{ command: string; input?: string }> = [];
	const gitCalls: Array<{ command: string; cwd: string }> = [];
	const openedUrls: string[] = [];
	const waits: number[] = [];
	const questions: string[] = [];
	const risks: boolean[] = [];
	const running = { now: 0, most: 0 };
	const askGit = (command: readonly string[], cwd: string) => {
		gitCalls.push({ command: command.join(" "), cwd });
		if (!doesGitAnswer) return GIT_FAILS;
		const isYes = command[1] === "ls-files" ? isTracked : isIgnored || isListed(cwd, command.at(-1) ?? "");
		return isYes ? 0 : 1;
	};
	const tools: InitTools = {
		async run(command, options) {
			if (command[0] === "git") return { exitCode: askGit(command, options.cwd), stdout: "", output: "" };
			commands.push({ command: command.join(" "), ...(options.input ? { input: options.input } : {}) });
			running.now += 1;
			running.most = Math.max(running.most, running.now);
			await Promise.resolve();
			running.now -= 1;
			return { stdout: "", ...program(command, options) };
		},
		openUrl: (url) => void openedUrls.push(url),
		async confirm(question, isRisky = false) {
			questions.push(question);
			risks.push(isRisky);
			return answer;
		},
		async sleep(ms) {
			waits.push(ms);
			if (vi.isFakeTimers()) vi.advanceTimersByTime(ms);
		},
		isInteractive,
	};
	return { tools, commands, gitCalls, openedUrls, waits, questions, risks, running };
}

type Answer = Response | Error;
export const json = (body: unknown, init?: ResponseInit) => Response.json(body, init);

function answerWith(answer: Answer): Response {
	if (answer instanceof Error) throw answer;
	return answer.clone();
}

interface ServiceRequest {
	method: string;
	host: string;
	path: string;
	body: Record<string, unknown>;
	authorization: string;
}

interface Service {
	/** What it answers when asked for the code. */
	start?: Answer;
	/** What it answers each time the terminal asks for its key. When they run out, `rest`. */
	claims?: Answer[];
	rest?: Answer;
	/** What it answers when the key is tested. */
	check?: Answer;
}

export function fakeService(service: Service = {}) {
	// The service's clock isn't the machine's: the code looks expired an hour ago.
	const code = { code: "BCDF-GHJK", url: "https://dash.example.com/auth/cli?code=BCDF-GHJK", expiresAt: 1 };
	const { start = json(code), claims = [], rest = json(CONNECTED) } = service;
	const { check = json({ objects: [], cursor: null }) } = service;
	const requests: ServiceRequest[] = [];
	const pending = [...claims];
	vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
		const request = new Request(input, init);
		const { host, pathname } = new URL(request.url);
		requests.push({
			method: request.method,
			host,
			path: pathname,
			body: JSON.parse((await request.text()) || "{}"),
			authorization: request.headers.get("Authorization") ?? "",
		});
		if (pathname === "/v1/cli/login") return answerWith(start);
		if (pathname === "/v1/cli/login/claim") return answerWith(pending.shift() ?? rest);
		return answerWith(check);
	});
	return { requests };
}

/** Runs `init` in a folder. `file` reads a file it left. */
export async function init(root: string, args: string[] = [], tools = fakeTools(), env = {}) {
	// A backup of the key must not end up in the configuration of who runs the tests.
	const home = await tempTree({});
	const service = { DEVULTUR_API_URL: "https://media.example.com/", XDG_CONFIG_HOME: home };
	const { io, lines, errors } = captureIo({ ...service, ...env });
	const exitCode = await runInitCommand(args, io, { root, tools: tools.tools });
	const file = (path: string) => readFile(join(root, path), "utf8");
	const hasFile = (path: string) => existsSync(join(root, path));
	return { exitCode, output: lines.join("\n"), error: errors.join("\n"), file, hasFile, ...tools };
}

export const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
