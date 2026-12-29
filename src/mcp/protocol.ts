// The Model Context Protocol over stdin and stdout, only with tools: one JSON-RPC message per line.
// https://modelcontextprotocol.io/specification
import type { Readable } from "node:stream";

/** Those whose messages for tools are the ones written here. The first one is what a newer client gets. */
const VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];

const ErrorCode = {
	PARSE: -32700,
	INVALID_REQUEST: -32600,
	UNKNOWN_METHOD: -32601,
	INVALID_PARAMS: -32602,
	INTERNAL: -32603,
} as const;

export interface ToolResult {
	content: Array<{ type: "text"; text: string }>;
	isError?: boolean;
}

export interface McpServer {
	info: { name: string; version: string };
	instructions: string;
	tools: ReadonlyArray<{ name: string } & Record<string, unknown>>;
	/** `null`: there's no tool with that name. `signal`: nobody wants it anymore, and it may not have started. */
	call(name: string, input: Record<string, unknown>, signal: AbortSignal): Promise<ToolResult | null>;
}

type Id = string | number;
interface Message {
	id?: Id;
	method?: unknown;
	params?: Record<string, unknown>;
}

class RpcError extends Error {
	constructor(
		readonly code: number,
		message: string,
	) {
		super(message);
	}
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
	value !== null && typeof value === "object" && !Array.isArray(value);

async function answer(server: McpServer, { method, params = {} }: Message, signal: AbortSignal): Promise<object> {
	if (method === "ping") return {};
	if (method === "tools/list") return { tools: server.tools };
	if (method === "initialize") {
		const asked = String(params.protocolVersion);
		return {
			protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0],
			capabilities: { tools: {} },
			serverInfo: server.info,
			instructions: server.instructions,
		};
	}
	if (method !== "tools/call") throw new RpcError(ErrorCode.UNKNOWN_METHOD, `Unknown method: ${String(method)}`);
	const { name, arguments: input = {} } = params;
	if (!isRecord(input)) throw new RpcError(ErrorCode.INVALID_PARAMS, "arguments has to be an object");
	const result = await server.call(String(name), input, signal);
	if (result) return result;
	throw new RpcError(ErrorCode.INVALID_PARAMS, `Unknown tool: ${String(name)}`);
}

const failure = (id: Id | null, code: number, message: string) => ({ jsonrpc: "2.0", id, error: { code, message } });

/** Answers the messages of one client. */
class Conversation {
	private readonly running = new Map<Id, AbortController>();

	constructor(private readonly server: McpServer) {}

	/** The ones that haven't started won't. */
	stop(): void {
		for (const controller of this.running.values()) controller.abort();
	}

	async replyTo(line: string): Promise<unknown> {
		let message: unknown;
		try {
			message = JSON.parse(line);
		} catch {
			return failure(null, ErrorCode.PARSE, "That isn't JSON");
		}
		if (!Array.isArray(message)) return this.reply(message);
		// Version 2025-03-26 sends several at once.
		if (message.length === 0) return failure(null, ErrorCode.INVALID_REQUEST, "There are no messages");
		const answers = (await Promise.all(message.map((single) => this.reply(single)))).filter(Boolean);
		return answers.length > 0 ? answers : null;
	}

	private async reply(message: unknown): Promise<object | null> {
		if (!isRecord(message)) return failure(null, ErrorCode.INVALID_REQUEST, "A message is an object");
		const { id, method, params } = message as Message;
		if (method === "notifications/cancelled") this.running.get(params?.requestId as Id)?.abort();
		// A notification, or an answer to something this server never asks.
		if (id === undefined || id === null || method === undefined) return null;
		const controller = new AbortController();
		this.running.set(id, controller);
		try {
			const result = await answer(this.server, message as Message, controller.signal);
			// The client doesn't expect an answer to one it cancelled.
			return controller.signal.aborted ? null : { jsonrpc: "2.0", id, result };
		} catch (error) {
			if (controller.signal.aborted) return null;
			const code = error instanceof RpcError ? error.code : ErrorCode.INTERNAL;
			return failure(id, code, error instanceof Error ? error.message : String(error));
		} finally {
			this.running.delete(id);
		}
	}
}

/** Only `\n` ends a message: `readline` also splits at other characters, which a text can have. */
async function* linesOf(input: Readable): AsyncGenerator<string> {
	input.setEncoding("utf8");
	let rest = "";
	for await (const chunk of input) {
		const lines = (rest + chunk).split("\n");
		rest = lines.pop() ?? "";
		yield* lines;
	}
	yield rest;
}

interface Streams {
	input: Readable;
	write: (line: string) => void;
	/** Somebody wants the server to end: what already started finishes. */
	stop?: AbortSignal;
}

/** Answers until the client closes the input, and then finishes what it was doing. */
export async function serve(server: McpServer, { input, write, stop }: Streams): Promise<void> {
	const conversation = new Conversation(server);
	const pending = new Set<Promise<void>>();
	stop?.addEventListener("abort", () => {
		conversation.stop();
		input.destroy();
	});
	try {
		for await (const line of linesOf(input)) {
			if (!line.trim()) continue;
			const work = conversation.replyTo(line).then((message) => {
				if (message) write(JSON.stringify(message));
				pending.delete(work);
			});
			pending.add(work);
		}
	} catch (error) {
		// Reading a stream that was closed on purpose fails.
		if (!stop?.aborted) throw error;
	}
	await Promise.all(pending);
}
