// `devultur mcp`: the same commands as tools for a coding agent, over the Model Context Protocol.
import { statSync } from "node:fs";
import { isAbsolute } from "node:path";
import type { Readable } from "node:stream";
import { type CommandContext, ExitCode } from "../account/action";
import { systemTools } from "../init/tools";
import { type McpServer, serve, type ToolResult } from "../mcp/protocol";
import { argsFor, describeTool, TOOLS } from "../mcp/tools";
import { loginCommand } from "./login";
import type { Command, CommandIo } from "./types";

const USAGE = `Usage: devultur mcp

Runs an MCP server on stdin and stdout, so that a coding agent can manage your projects with the same commands as this
CLI. Add it to your agent as a local server:

  { "mcpServers": { "devultur": { "command": "pnpm", "args": ["dlx", "devultur", "mcp"] } } }

It works with the session of devultur login. The agent can also ask for one, and you approve it in the browser. New keys
are saved in the app's env file, and they aren't in the answers.`;

const INSTRUCTIONS = `Manage the person's Devultur projects: file uploads, video and delivery for apps.
Call whoami first. If it isn't signed in, call sign_in and give the person the link.
Tell the person what you're about to change and wait for their yes, unless they already asked for exactly that.
If a tool answers approval_required, give the person its link, and once they approve it call the same tool with approvalId.
Keys and webhook secrets are saved in an env file and never shown. Don't read them out.
To set up a project like another one: export_settings there, then create_project and apply_settings with the new slug, and
create_key for its own key.`;

const SIGN_IN = {
	name: "sign_in",
	description:
		"Start signing this computer in to the person's Devultur account. It answers with a link and a code for the person to approve in the browser. Then check with whoami.",
	inputSchema: { type: "object", properties: {}, additionalProperties: false },
	annotations: { readOnlyHint: false, destructiveHint: false },
};

const textResult = (text: string, isError = false): ToolResult => ({
	content: [{ type: "text", text }],
	...(isError ? { isError } : {}),
});

function capture(env: CommandIo["env"], onLine: () => void = () => {}) {
	const [lines, errors]: [string[], string[]] = [[], []];
	const keep = (list: string[]) => (line: string) => {
		list.push(line);
		onLine();
	};
	const io: CommandIo = { env, log: keep(lines), error: keep(errors) };
	return { io, lines, errors };
}

const WAITING_IN_BROWSER = "Waiting for you in the browser";

/** Signs in without keeping the agent waiting: answers as soon as there's a link, and goes on until the person approves it. */
class SignIn {
	private current: Promise<ToolResult> | null = null;
	/** Why the last one ended, once nobody was waiting for its answer. */
	private lastFailure = "";

	constructor(
		private readonly env: CommandIo["env"],
		private readonly tools: CommandContext["tools"],
	) {}

	takeFailure(): string {
		const failure = this.lastFailure;
		this.lastFailure = "";
		return failure;
	}

	start(): Promise<ToolResult> {
		this.current ??= new Promise<ToolResult>((resolve) => {
			this.lastFailure = "";
			const { io, lines, errors } = capture(this.env, () => {
				if (lines.at(-1)?.startsWith(WAITING_IN_BROWSER)) resolve(textResult(lines.slice(0, -1).join("\n").trim()));
			});
			loginCommand.run([], io, { tools: this.tools }).then((exitCode) => {
				this.current = null;
				const isDone = exitCode === ExitCode.DONE;
				if (!isDone) this.lastFailure = errors.join("\n").trim();
				resolve(textResult([...lines, ...errors].join("\n").trim(), !isDone));
			});
		});
		return this.current;
	}
}

function folderOf(input: Record<string, unknown>, root: string): string | null {
	const { folder = root } = input;
	if (typeof folder !== "string" || !isAbsolute(folder)) return null;
	return statSync(folder, { throwIfNoEntry: false })?.isDirectory() ? folder : null;
}

export interface McpEnvironment extends CommandContext {
	input: Readable;
	version: string;
	stop?: AbortSignal;
}

export async function runMcp(io: CommandIo, { root, tools, input, version, stop }: McpEnvironment): Promise<void> {
	const signIn = new SignIn(io.env, tools);
	const runTool = async (name: string, toolInput: Record<string, unknown>): Promise<ToolResult> => {
		const tool = TOOLS.find((candidate) => candidate.name === name);
		if (!tool) return textResult(`Unknown tool: ${name}`, true);
		const folder = folderOf(toolInput, root);
		if (!folder) return textResult("folder has to be the absolute path of a folder that exists", true);
		const args = argsFor(tool, toolInput);
		if ("error" in args) return textResult(args.error, true);
		const { io: captured, lines, errors } = capture(io.env);
		const exitCode = await tool.command.run(args, captured, { root: folder, tools });
		const isDone = exitCode === ExitCode.DONE || exitCode === ExitCode.WAITING;
		const result = textResult(lines.join("\n"), !isDone);
		// What it said it was doing, apart from its answer in JSON.
		const notes = [...errors, ...(name === "whoami" ? [signIn.takeFailure()] : [])].join("\n").trim();
		if (notes) result.content.push({ type: "text", text: notes });
		return result;
	};
	// One at a time: two of them could be writing the same env file.
	let queue: Promise<unknown> = Promise.resolve();
	const call: McpServer["call"] = async (name, toolInput, signal) => {
		if (name === SIGN_IN.name) return signIn.start();
		if (!TOOLS.some((tool) => tool.name === name)) return null;
		const result = queue.then(() => (signal.aborted ? textResult("Cancelled", true) : runTool(name, toolInput)));
		queue = result.catch(() => {});
		return result;
	};
	const server = {
		info: { name: "devultur", version },
		instructions: INSTRUCTIONS,
		tools: [SIGN_IN, ...TOOLS.map(describeTool)],
		call,
	};
	await serve(server, { input, write: io.log, stop });
}

export const mcpCommand: Command = {
	name: "mcp",
	summary: "Run an MCP server, for a coding agent to use these commands",
	usage: USAGE,
	async run(args, io) {
		if (args.length > 0) {
			io.error(`Unexpected argument: ${args[0]}\n\n${USAGE}`);
			return ExitCode.MISUSE;
		}
		// Nobody can answer a question here: what the client writes are messages.
		const tools = { ...systemTools, isInteractive: false };
		// Agents end their servers with a signal: a key that's being created still has to be saved.
		const stop = new AbortController();
		for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => stop.abort());
		await runMcp(io, {
			stop: stop.signal,
			root: process.cwd(),
			tools,
			input: process.stdin,
			version: io.version ?? "0",
		});
		return ExitCode.DONE;
	},
};
