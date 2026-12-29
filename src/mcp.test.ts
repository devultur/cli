import { PassThrough } from "node:stream";
import { afterEach, expect, it, vi } from "vitest";
import { APPROVAL, done, fakeAccount, needsApproval, terminal } from "./account-test-support";
import { runMcp } from "./commands/mcp";
import { TOOLS } from "./mcp/tools";
import { captureIo } from "./test-support";

afterEach(() => void vi.unstubAllGlobals());

const request = (id: number, method: string, params?: object) => ({ jsonrpc: "2.0", id, method, params });
const call = (id: number, name: string, args: object = {}) => request(id, "tools/call", { name, arguments: args });

/** Sends those messages, closes the input and gives back the answers by id. */
async function talk(at: Awaited<ReturnType<typeof terminal>>, messages: Array<object | string>) {
	const { io, lines, errors } = captureIo(at.env);
	const input = new PassThrough();
	const isOver = runMcp(io, { root: at.root, tools: at.tools, input, version: "1.2.3" });
	for (const message of messages) input.write(`${typeof message === "string" ? message : JSON.stringify(message)}\n`);
	input.end();
	await isOver;
	const answers = lines.map((line) => JSON.parse(line));
	const resultOf = (id: number) => {
		const { result } = answers.find((answer) => answer.id === id);
		const text = result.content[0].text;
		return { isError: result.isError ?? false, text, json: () => JSON.parse(text) };
	};
	return { answers, resultOf, output: lines.join("\n"), errors };
}

it("introduces itself, and says which tools change or lose something", async () => {
	const { answers } = await talk(await terminal(), [
		request(1, "initialize", { protocolVersion: "2025-03-26", capabilities: {} }),
		{ jsonrpc: "2.0", method: "notifications/initialized" },
		request(2, "initialize", { protocolVersion: "2099-01-01" }),
		request(3, "ping"),
		request(4, "tools/list"),
		request(5, "resources/list"),
		"not json",
		call(6, "format_disk"),
	]);
	expect(answers).toHaveLength(7);
	const byId = (id: number | null) => answers.find((answer) => answer.id === id);
	expect(byId(1).result).toMatchObject({ protocolVersion: "2025-03-26", serverInfo: { version: "1.2.3" } });
	expect(byId(2).result.protocolVersion).toBe("2025-06-18");
	expect(byId(3).result).toEqual({});
	expect(byId(5).error.code).toBe(-32601);
	expect(byId(6).error.code).toBe(-32602);
	expect(byId(null).error.code).toBe(-32700);
	const { tools } = byId(4).result;
	expect(tools).toHaveLength(TOOLS.length + 1);
	const annotationsOf = (name: string) => tools.find((tool: { name: string }) => tool.name === name).annotations;
	expect(annotationsOf("list_keys")).toEqual({ readOnlyHint: true, destructiveHint: false });
	expect(annotationsOf("delete_project")).toEqual({ readOnlyHint: false, destructiveHint: true });
});

it("creates a key without ever showing it, and one after another in the same file", async () => {
	const { operations } = fakeAccount({
		"keys.create": [
			done({ key: "dvt_test_first", name: "a", prefix: "dvt_test_f" }),
			done({ key: "dvt_test_second", name: "b", prefix: "dvt_test_s" }),
		],
	});
	const at = await terminal();
	const { resultOf, output } = await talk(at, [
		call(1, "create_key", { name: "--live", project: "shop", scopes: ["media:read"] }),
		call(2, "create_key", { name: "b", project: "shop", variable: "OTHER" }),
	]);
	expect(resultOf(1).json()).toMatchObject({ savedIn: { file: ".env.local", variable: "DEVULTUR_SECRET" } });
	expect(resultOf(2).isError).toBe(false);
	const text = await at.file(".env.local");
	expect(text).toContain("DEVULTUR_SECRET=dvt_test_first\n");
	expect(text).toContain("OTHER=dvt_test_second\n");
	for (const secret of ["dvt_test_first", "dvt_test_second"]) expect(output).not.toContain(secret);
	// What the agent writes as a name can't turn into an option.
	expect(operations()[0]?.input).toEqual({
		project: "shop",
		name: "--live",
		environment: "test",
		scopes: ["media:read"],
	});
});

it("gives the agent the link of an approval, and goes on with its id", async () => {
	fakeAccount({ "projects.delete": needsApproval, approval: done({ deleted: "shop" }) });
	const at = await terminal();
	const asked = await talk(at, [call(1, "delete_project", { project: "shop" })]);
	expect(asked.resultOf(1)).toMatchObject({ isError: false });
	expect(asked.resultOf(1).json()).toEqual({ status: "approval_required", approval: APPROVAL });
	const finished = await talk(at, [call(1, "delete_project", { project: "shop", approvalId: APPROVAL.id })]);
	expect(finished.resultOf(1).json()).toEqual({ deleted: "shop" });
});

it("doesn't call the service with something that isn't right", async () => {
	const { operations } = fakeAccount();
	const wrong = [
		call(1, "delete_project"),
		call(2, "delete_project", { project: 5 }),
		call(3, "create_key", { name: "a", project: "shop", what: 1 }),
		call(4, "list_projects", { folder: "relative" }),
		call(5, "list_projects", { folder: "/nobody/has/this" }),
		call(6, "delete_project", { project: "shop", dryRun: true }),
	];
	const { resultOf } = await talk(await terminal(), wrong);
	for (const id of [1, 2, 3, 4, 5]) expect(resultOf(id).isError).toBe(true);
	expect(resultOf(6).json().status).toBe("dry_run");
	expect(operations()).toEqual([]);
});

it("only asks each command for what it takes", async () => {
	const settings = { security: { encrypt: true } };
	fakeAccount({ "settings.get": done({ settings }), "webhooks.get": done({ webhook: null }) });
	const samples = { string: "shop", boolean: true, object: { upload: {} }, array: ["a"] };
	const at = await terminal({
		files: { ".env": "A=1\n", "devultur.json": JSON.stringify({ project: "s", settings }) },
	});
	const [backup] = (await talk(at, [call(1, "create_backup")])).resultOf(1).json().backup.id.split(" ");
	const changes = TOOLS.filter(({ effect }) => effect !== "read");
	const messages = changes.map(({ name, params = {} }, index) => {
		const input = Object.entries(params).map(([param, { type }]) => [param, samples[type]]);
		const { project: _unused, ...others } = Object.fromEntries(input);
		const ids = {
			...(name === "restore_backup" && { id: backup }),
			...(name === "apply_settings" && { backup: undefined }),
		};
		const needsProject = params.project?.isRequired ? { project: "shop" } : {};
		return call(index, name, { ...others, ...needsProject, ...ids, dryRun: true });
	});
	const { resultOf } = await talk(at, messages);
	const failed = changes.filter((_tool, index) => resultOf(index).isError).map(({ name }) => name);
	expect(failed).toEqual([]);
});

it("signs in with a link, without keeping the agent waiting", async () => {
	const owner = { user: { name: "Ana", email: "a@b.c" }, deviceName: "x", expiresAt: 1, skipsApprovals: false };
	const url = "https://dash.example.com/auth/cli?code=BCDF-GHJK";
	const { requests } = fakeAccount({
		"POST /v1/cli/login": { code: "BCDF-GHJK", url, expiresAt: 1 },
		"POST /v1/cli/login/claim": { status: "connected", session: { token: "dvt_cli_new", expiresAt: 5 } },
		"GET /v1/cli/session": owner,
	});
	const at = await terminal({ isSignedIn: false });
	const { resultOf, output } = await talk(at, [call(1, "whoami"), call(2, "sign_in"), call(3, "sign_in")]);
	expect(resultOf(1)).toMatchObject({ isError: true });
	expect(resultOf(1).json().code).toBe("not_signed_in");
	expect(resultOf(2).text).toContain(url);
	expect(resultOf(3).text).toBe(resultOf(2).text);
	expect(requests.filter(({ url }) => url.endsWith("/login"))).toHaveLength(1);
	expect(output).not.toContain("dvt_cli_new");
	await vi.waitFor(async () => expect((await talk(at, [call(1, "whoami")])).resultOf(1).isError).toBe(false));
});

it("works in the folder it's told", async () => {
	const [at, other] = [await terminal(), await terminal({ files: { ".env.local": "A=1\n" } })];
	const { resultOf } = await talk(at, [call(1, "create_backup"), call(2, "create_backup", { folder: other.root })]);
	expect(resultOf(1).json().code).toBe("nothing_to_back_up");
	expect(resultOf(2).json().backup.files).toEqual([".env.local"]);
});

it("doesn't do a call that was cancelled before it started, nor answer it", async () => {
	const { operations } = fakeAccount({
		"projects.list": done({ projects: [] }),
		"keys.revoke": done({ revoked: "a" }),
	});
	const { answers } = await talk(await terminal(), [
		call(1, "list_projects"),
		call(2, "revoke_key", { name: "a", project: "shop" }),
		{ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 2 } },
	]);
	expect(answers.map(({ id }) => id)).toEqual([1]);
	expect(operations().map(({ operation }) => operation)).toEqual(["projects.list"]);
});

it("finishes what it was doing when it's told to stop", async () => {
	const stop = new AbortController();
	fakeAccount({ "keys.create": done({ key: "dvt_test_raw", name: "a" }) });
	const service = fetch;
	vi.stubGlobal("fetch", async (...request: Parameters<typeof fetch>) => {
		stop.abort();
		return service(...request);
	});
	const at = await terminal();
	const { io, lines } = captureIo(at.env);
	const input = new PassThrough();
	const isOver = runMcp(io, { root: at.root, tools: at.tools, input, version: "1", stop: stop.signal });
	input.write(`${JSON.stringify(call(1, "create_key", { name: "a", project: "shop" }))}\n`);
	await isOver;
	expect(await at.file(".env.local")).toContain("dvt_test_raw");
	expect(lines).toEqual([]);
});

it("reads several messages at once, and one with any character", async () => {
	const { answers } = await talk(await terminal(), [
		[request(1, "ping"), { jsonrpc: "2.0", method: "notifications/initialized" }, request(2, "ping")],
		'{"jsonrpc":"2.0","id":3,"method":"ping","params":{"x":"a\u2028b"}}',
	]);
	expect(answers[0].map(({ id }: { id: number }) => id)).toEqual([1, 2]);
	expect(answers[1]).toMatchObject({ id: 3, result: {} });
});

it("tells why signing in failed, once, and what a change was", async () => {
	fakeAccount({
		"POST /v1/cli/login": { code: "A", url: "https://dash.example.com/x", expiresAt: 1 },
		"POST /v1/cli/login/claim": { status: "denied" },
	});
	const out = await terminal({ isSignedIn: false });
	const textsOf = ({ answers }: Awaited<ReturnType<typeof talk>>, id: number) =>
		answers.find((answer) => answer.id === id).result.content.map(({ text }: { text: string }) => text);
	const started = await talk(out, [call(1, "sign_in"), call(2, "create_backup"), call(3, "whoami"), call(4, "whoami")]);
	expect(textsOf(started, 3)[1]).toContain("refused in the browser");
	expect(textsOf(started, 4)).toHaveLength(1);
	fakeAccount({ "projects.delete": done({ deleted: "shop" }) });
	const changed = await talk(await terminal(), [call(1, "delete_project", { project: "shop" })]);
	expect(textsOf(changed, 1)[1]).toContain("Delete the project shop");
});
