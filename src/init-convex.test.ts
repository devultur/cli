import { cp } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeService, fakeTools, init, json, KEY, NEXT_APP, type Program, packageJson } from "./init-test-support";
import { tempTree } from "./test-support";

const CONVEX_APP = {
	...NEXT_APP,
	"package.json": packageJson({ next: "16.0.0", react: "19.2.0", convex: "1.30.0" }),
	"convex/schema.ts": "",
	".env.local": "CONVEX_DEPLOYMENT=dev:happy-otter-1\n",
};

afterEach(() => void vi.unstubAllGlobals());

/** A deployment with those variables, and the component's installer. `hidden`: the ones it keeps as secrets. */
function deployment(variables: Record<string, string> = {}, hidden: string[] = [], notice = ""): Program {
	return (command) => {
		const [action, name = ""] = command.slice(command.indexOf("env") + 1);
		if (command.includes("devultur-init")) {
			return { exitCode: 0, output: "✅ Created convex/devultur.ts\n\n📋 Next steps:\n 1. Set your environment" };
		}
		if (action !== "get") return { exitCode: 0, output: "" };
		if (hidden.includes(name)) {
			return { exitCode: 1, output: `✖ ${name} is a secret: its value can be overwritten but not read` };
		}
		const value = variables[name];
		// `convex env get` says on stderr that it doesn't exist, and ends well.
		return value === undefined
			? { exitCode: 0, output: `✖ Environment variable "${name}" not found${notice}` }
			: { exitCode: 0, output: `(node:1) Warning: this is old\n${value}\n`, stdout: `${value}\n` };
	};
}

const READ_KEY = { command: "pnpm exec convex env get DEVULTUR_SECRET" };
const READ_URL = { command: "pnpm exec convex env get DEVULTUR_API_URL" };
const READS = [READ_KEY, READ_URL];
const SET_KEY = { command: "pnpm exec convex env set DEVULTUR_SECRET", input: KEY };
const SET_URL = { command: "pnpm exec convex env set DEVULTUR_API_URL", input: "https://media.example.com" };
const ADD = { command: "pnpm add @devultur/convex @devultur/react" };
const ADD_COMPONENT = { command: "pnpm exec devultur-init" };
const connections = (requests: Array<{ path: string }>) => requests.filter(({ path }) => path.startsWith("/v1/cli"));

it("saves the key in the deployment, out of the arguments, and then adds the component", async () => {
	fakeService();
	const root = await tempTree(CONVEX_APP);
	const { exitCode, commands, output, hasFile, running } = await init(root, [], fakeTools({ program: deployment() }));
	expect(exitCode).toBe(0);
	expect(commands).toEqual([...READS, ADD, READ_URL, SET_URL, READ_KEY, SET_KEY, ADD_COMPONENT]);
	// With a local deployment, each command starts its own backend.
	expect(running.most).toBe(1);
	expect(output).toContain("  - Save the key and the URL of Devultur in your Convex deployment, dev:happy-otter-1.\n");
	expect(output).toContain("Created convex/devultur.ts");
	expect(output).not.toContain("Set your environment");
	expect(output).toContain("  1. Run pnpm exec convex dev\n");
	expect(hasFile("lib/media.ts")).toBe(false);
});

it("uses the key the deployment already has, and leaves it alone", async () => {
	const { requests } = fakeService();
	const saved = { DEVULTUR_SECRET: "dvt_live_in-use", DEVULTUR_API_URL: "https://media.example.com" };
	const program = deployment(saved);
	const { exitCode, commands, output, file } = await init(await tempTree(CONVEX_APP), [], fakeTools({ program }));
	expect(exitCode).toBe(0);
	expect(commands).toEqual([...READS, ADD, ADD_COMPONENT]);
	expect(requests.map(({ path, authorization }) => [path, authorization])).toEqual([
		["/v1/assets", "Bearer dvt_live_in-use"],
	]);
	expect(output).not.toContain("Save the");
	expect(output).not.toContain("dvt_live_in-use");
	expect(output).not.toContain("This is a test key");
	expect(await file(".env.local")).toBe(CONVEX_APP[".env.local"]);
});

it("says that Devultur accepts the key only once it does", async () => {
	fakeService({ check: json({ error: "Invalid API key" }, { status: 401 }) });
	const { output, exitCode } = await init(await tempTree(CONVEX_APP), [], fakeTools({ program: deployment() }));
	expect([exitCode, output.includes("\nDevultur accepts the key")]).toEqual([1, false]);
});

it("isn't stopped by an empty key in the terminal: the app reads the one of its deployment", async () => {
	fakeService();
	const tools = fakeTools({ program: deployment() });
	const { exitCode, commands, file } = await init(await tempTree(CONVEX_APP), [], tools, { DEVULTUR_SECRET: "" });
	expect([exitCode, commands.at(-2)]).toEqual([0, SET_KEY]);
	expect(await file(".env.local")).toContain(KEY);
});

it("completes a deployment where somebody saved only the key", async () => {
	fakeService();
	const program = deployment({ DEVULTUR_SECRET: "dvt_test_by-hand" });
	const { commands, output } = await init(await tempTree(CONVEX_APP), [], fakeTools({ program }));
	expect(commands.filter(({ command }) => command.includes("env set"))).toEqual([SET_URL]);
	expect(output).toContain("  - Save the URL of Devultur in your Convex deployment, dev:happy-otter-1.\n");
});

it("leaves the URL of the deployment, and checks the key against it before saving it there", async () => {
	const { requests } = fakeService({ check: json({ error: "Invalid API key" }, { status: 401 }) });
	const program = deployment({ DEVULTUR_API_URL: "https://media.my-app.com" });
	const { exitCode, error, commands } = await init(await tempTree(CONVEX_APP), [], fakeTools({ program }));
	expect(commands).toEqual(READS);
	expect(requests.map(({ host, path }) => host + path)).toEqual([
		"media.example.com/v1/cli/login",
		"media.example.com/v1/cli/login/claim",
		"media.my-app.com/v1/assets",
	]);
	expect([exitCode, error]).toEqual([1, expect.stringContaining("https://media.my-app.com doesn't accept the key")]);
});

it("changes nothing when the deployment has another credential, or won't say", async () => {
	const { requests } = fakeService();
	const root = await tempTree(CONVEX_APP);
	const own = await init(root, [], fakeTools({ program: deployment({ DEVULTUR_SECRET: "my-own-worker" }) }));
	expect(own).toMatchObject({ exitCode: 1, commands: READS });
	expect(own.error).toContain("DEVULTUR_SECRET in your Convex deployment isn't a Devultur API key");
	expect(own.error).toContain("run pnpm exec convex env remove DEVULTUR_SECRET and run devultur init again");
	expect(own.error).not.toContain("my-own-worker");

	const silent = await init(root, [], fakeTools({ program: () => ({ exitCode: 1, output: "Not logged in" }) }));
	expect(silent).toMatchObject({ exitCode: 1, commands: [READ_KEY], error: expect.stringContaining("Not logged in") });
	expect(requests).toEqual([]);
});

it("says how to change a key of the deployment that no longer works", async () => {
	fakeService({ check: json({ error: "Invalid API key" }, { status: 401 }) });
	const program = deployment({ DEVULTUR_SECRET: "dvt_test_revoked" });
	const { exitCode, error } = await init(await tempTree(CONVEX_APP), [], fakeTools({ program }));
	expect(exitCode).toBe(1);
	expect(error).toContain("the key in your Convex deployment: Invalid API key.");
	expect(error).toContain("run pnpm exec convex env remove DEVULTUR_SECRET");
});

it("doesn't copy a key that no longer works to the deployment", async () => {
	fakeService({ check: json({ error: "Invalid API key" }, { status: 401 }) });
	const app = { ...CONVEX_APP, ".env.local": `${CONVEX_APP[".env.local"]}DEVULTUR_SECRET=dvt_test_revoked\n` };
	const { error, commands } = await init(await tempTree(app), [], fakeTools({ program: deployment() }));
	expect(error).toContain("doesn't accept the key in .env.local");
	expect(commands).toEqual(READS);
});

it("says which key goes to the deployment when the app already has one", async () => {
	fakeService();
	const program = deployment();
	const tools = fakeTools({ program });
	const exported = await init(await tempTree(CONVEX_APP), [], tools, { DEVULTUR_SECRET: "dvt_live_exported" });
	expect(exported.output).toContain(
		"  - Save the key that is in this terminal and the URL of Devultur in your Convex deployment, dev:happy-otter-1.\n",
	);
	expect(exported.commands.at(-2)).toEqual({ ...SET_KEY, input: "dvt_live_exported" });

	const own = "CONVEX_SELF_HOSTED_URL=http://127.0.0.1:3210\n";
	const run = async (text: string) => {
		const app = { ...CONVEX_APP, ".env.local": text };
		return (await init(await tempTree(app), ["--dry-run"], fakeTools({ program }))).output;
	};
	const warning = "Check that http://127.0.0.1:3210 isn't the Convex of production: it gets";
	expect(await run(own)).toContain(`${warning} a test key.`);
	expect(await run(`${own}DEVULTUR_SECRET=dvt_live_1\n`)).toContain(`${warning} the key that is in .env.local.`);
});

describe("what Convex answers", () => {
	const saved = { DEVULTUR_SECRET: "dvt_live_in-use", DEVULTUR_API_URL: "https://media.example.com" };
	const notices = "WebSocket closed with code 1006: \nAttempting reconnect in 412ms\nWebSocket reconnected\n";
	/** The same answers, after what older versions tell on stdout, and with another exit code. */
	const answersAfter =
		(variables: Record<string, string>, exitCode = 0): Program =>
		(command, options) => {
			const { stdout = "", ...answered } = deployment(variables)(command, options);
			if (!command.includes("get")) return answered;
			return { exitCode, stdout: notices + stdout, output: notices + answered.output };
		};

	it.each([
		["after telling that it reconnected", answersAfter(saved)],
		["when it fails to close", answersAfter(saved, 134)],
		["in color", answersAfter({ ...saved, DEVULTUR_SECRET: "\u001b[33mdvt_live_in-use\u001b[39m" })],
	])("is only its last line: %s", async (_what, program) => {
		const { requests } = fakeService();
		const { exitCode, commands } = await init(await tempTree(CONVEX_APP), [], fakeTools({ program }));
		expect([exitCode, commands]).toEqual([0, [...READS, ADD, ADD_COMPONENT]]);
		expect(requests.map(({ authorization }) => authorization)).toEqual(["Bearer dvt_live_in-use"]);
	});

	it("isn't its notices when the variable isn't there", async () => {
		fakeService();
		for (const exitCode of [0, 124]) {
			const { commands, ...connected } = await init(
				await tempTree(CONVEX_APP),
				[],
				fakeTools({ program: answersAfter({}, exitCode) }),
			);
			expect(connected.exitCode).toBe(0);
			expect(commands).toEqual([...READS, ADD, READ_URL, SET_URL, READ_KEY, SET_KEY, ADD_COMPONENT]);
		}
	});

	it.each([1, 124, 127])("isn't that there's none when it doesn't say so: exit code %d", async (exitCode) => {
		const { requests } = fakeService();
		const tools = fakeTools({ program: () => ({ exitCode, output: "" }) });
		const { error, commands, ...refused } = await init(await tempTree(CONVEX_APP), [], tools);
		expect([refused.exitCode, commands, requests]).toEqual([1, [READ_KEY], []]);
		expect(error).toContain("Convex didn't say if your deployment already has a DEVULTUR_SECRET");
	});

	it.each([
		["a key that isn't in its last line", "dvt_live_in-use\nWebSocket closed with code 1006\n", 0],
		["the credential of another service, with spaces", "correct horse battery staple\n", 0],
		["one from a Convex that fails to close", "correct horse battery staple\n", 134],
	])("is never shown when it may be the value: %s", async (_what, said, exitCode) => {
		const { requests } = fakeService();
		const tools = fakeTools({ program: () => ({ exitCode, stdout: said, output: said }) });
		const { error, output, commands, ...refused } = await init(await tempTree(CONVEX_APP), [], tools);
		expect([refused.exitCode, commands, requests]).toEqual([1, [READ_KEY], []]);
		expect(error).toContain("may be the value. To see it, run pnpm exec convex env get DEVULTUR_SECRET");
		for (const line of said.trim().split("\n")) expect(error + output).not.toContain(line);
	});

	it("is shown when it says what went wrong", async () => {
		fakeService();
		const tools = fakeTools({ program: () => ({ exitCode: 1, output: "Log in with convex login\n" }) });
		const { error } = await init(await tempTree(CONVEX_APP), [], tools);
		expect(error).toContain("Convex didn't say if your deployment already has a DEVULTUR_SECRET:\nLog in with convex");
	});

	it("is that there's none when the value is empty", async () => {
		fakeService();
		const program: Program = (command) => ({ exitCode: 0, output: "\n", stdout: command.includes("get") ? "\n" : "" });
		const { exitCode, commands } = await init(await tempTree(CONVEX_APP), [], fakeTools({ program }));
		expect([exitCode, commands.at(-2)]).toEqual([0, SET_KEY]);
	});

	it("may be late and still say that it hides the value", async () => {
		const { requests } = fakeService();
		const program: Program = (command, options) => {
			const answered = deployment({ DEVULTUR_API_URL: saved.DEVULTUR_API_URL }, ["DEVULTUR_SECRET"])(command, options);
			return command.includes("DEVULTUR_SECRET") ? { ...answered, exitCode: 124 } : answered;
		};
		const { exitCode, commands } = await init(await tempTree(CONVEX_APP), [], fakeTools({ program }));
		expect([exitCode, commands, requests]).toEqual([0, [...READS, ADD, ADD_COMPONENT], []]);
	});
});

describe("a Convex that doesn't finish in time", () => {
	const late = { exitCode: 124, output: "It didn't finish in time, and it was stopped." };
	const isCalled = (command: readonly string[], action: string) => command.join(" ").includes(`env ${action}`);

	it("is given three minutes", async () => {
		fakeService();
		const waits = new Set<number | undefined>();
		const program: Program = (command, options) => {
			if (command.includes("convex")) waits.add(options.timeoutMs);
			return deployment()(command, options);
		};
		await init(await tempTree(CONVEX_APP), [], fakeTools({ program }));
		expect([...waits]).toEqual([180_000]);
	});

	it("may have answered already", async () => {
		const { requests } = fakeService();
		const saved = deployment({ DEVULTUR_SECRET: "dvt_live_in-use", DEVULTUR_API_URL: "https://media.example.com" });
		const program: Program = (command, options) => {
			const { stdout, output } = saved(command, options);
			return isCalled(command, "get") ? { ...late, stdout, output: output + late.output } : { exitCode: 0, output };
		};
		const { exitCode } = await init(await tempTree(CONVEX_APP), [], fakeTools({ program }));
		expect(exitCode).toBe(0);
		expect(requests.map(({ authorization }) => authorization)).toEqual(["Bearer dvt_live_in-use"]);
	});

	it.each([
		["has saved what it was given", late, true, 0],
		["hasn't saved it", late, false, 1],
		["had saved it when it failed to close", { exitCode: 134, output: "✔ Successfully set it" }, true, 0],
	])("is asked again, and %s", async (_what, answered, isSaved, expected) => {
		fakeService();
		const variables: Record<string, string> = {};
		const program: Program = (command, options) => {
			if (!isCalled(command, "set")) return deployment(variables)(command, options);
			if (isSaved) variables[command.at(-1) ?? ""] = options.input ?? "";
			return answered;
		};
		const { exitCode, error } = await init(await tempTree(CONVEX_APP), [], fakeTools({ program }));
		expect([exitCode, error.includes("Convex didn't save DEVULTUR_API_URL")]).toEqual([expected, !isSaved]);
	});
});

it("says why Convex didn't save a variable, also when it can't be asked again", async () => {
	fakeService();
	let hasFailed = false;
	const program: Program = (command, options) => {
		hasFailed ||= command.includes("set");
		return hasFailed ? { exitCode: 1, output: "Your session has expired" } : deployment()(command, options);
	};
	const { exitCode, error } = await init(await tempTree(CONVEX_APP), [], fakeTools({ program }));
	expect(exitCode).toBe(1);
	expect(error).toContain("Convex didn't save DEVULTUR_API_URL:\nYour session has expired");
});

it("never shows the key when Convex fails to save it", async () => {
	fakeService();
	const program: Program = (command, options) =>
		command.join(" ").endsWith("env set DEVULTUR_SECRET")
			? { exitCode: 1, output: `couldn't set it to '${options.input}'\ngiven: ${options.input}` }
			: deployment()(command, options);
	const { error, output } = await init(await tempTree(CONVEX_APP), [], fakeTools({ program }));
	expect(error).toContain("Convex didn't save DEVULTUR_SECRET:\ncouldn't set it to '(its value)'\ngiven: (its value)");
	expect(error + output).not.toContain(KEY);
});

it.each([
	["the key", "DEVULTUR_SECRET", "dvt_live_theirs", [READ_KEY]],
	["the URL", "DEVULTUR_API_URL", "https://media.my-app.com", [READ_KEY, SET_KEY, ADD_COMPONENT]],
])("leaves %s that somebody saved while it was connecting", async (_what, name, value, rest) => {
	fakeService();
	const variables: Record<string, string> = {};
	const program: Program = (command, options) => {
		if (command.includes("add")) variables[name] = value;
		return deployment(variables)(command, options);
	};
	const { commands, exitCode, error, output, file } = await init(
		await tempTree(CONVEX_APP),
		[],
		fakeTools({ program }),
	);
	const isKey = name === "DEVULTUR_SECRET";
	expect(commands).toEqual([...READS, ADD, READ_URL, ...(isKey ? [SET_URL] : []), ...rest]);
	expect(exitCode).toBe(isKey ? 1 : 0);
	expect(error.includes("Your app doesn't use the one in .env.local")).toBe(isKey);
	expect(error + output).not.toContain(value);
	expect(await file(".env.local")).toContain(KEY);
});

describe("a deployment that hides its variables", () => {
	it.each([
		["", ""],
		[", also with another one in a file", "DEVULTUR_SECRET=dvt_test_local\n"],
	])("keeps its key, and says that it wasn't checked%s", async (_what, line) => {
		const { requests } = fakeService();
		const program = deployment({}, ["DEVULTUR_SECRET"]);
		const root = await tempTree({ ...CONVEX_APP, ".env.local": `${CONVEX_APP[".env.local"]}${line}` });
		const { exitCode, commands, output, hasFile } = await init(root, [], fakeTools({ program }));
		expect(exitCode).toBe(0);
		expect(commands).toEqual([...READS, ADD, READ_URL, SET_URL, ADD_COMPONENT]);
		expect(requests).toEqual([]);
		expect(output).not.toContain("Connect it");
		expect(output).not.toContain("Check that Devultur accepts the key");
		expect(output).not.toContain("Devultur accepts the key");
		expect(output).toContain("so the key wasn't checked");
		expect(hasFile("lib/media.ts")).toBe(false);
	});

	it("keeps its URL, and doesn't check the key against another", async () => {
		const { requests } = fakeService();
		const program = deployment({}, ["DEVULTUR_API_URL"]);
		const { exitCode, commands } = await init(await tempTree(CONVEX_APP), [], fakeTools({ program }));
		expect(exitCode).toBe(0);
		expect(commands).toEqual([...READS, ADD, READ_KEY, SET_KEY, ADD_COMPONENT]);
		expect(requests).toEqual(connections(requests));
	});
});

describe("which deployment gets the key", () => {
	const local = (text: string) => ({ ...CONVEX_APP, ".env.local": text });

	it.each([
		["a production key in the terminal", CONVEX_APP, { CONVEX_DEPLOY_KEY: "prod:happy-otter-1|c2VjcmV0" }],
		["one of its files", local("CONVEX_DEPLOYMENT=dev:a\nCONVEX_DEPLOY_KEY=prod:b|c2VjcmV0"), {}],
		["its other name", CONVEX_APP, { CONVEX_DEPLOYMENT_TOKEN: "prod:happy-otter-1|c2VjcmV0" }],
		["a key from before they had a type", CONVEX_APP, { CONVEX_DEPLOY_KEY: "happy-otter-1|c2VjcmV0" }],
		["a preview key", CONVEX_APP, { CONVEX_DEPLOY_KEY: "preview:team:shop|c2VjcmV0" }],
		["a production deployment", local("CONVEX_DEPLOYMENT=prod:happy-otter-1"), {}],
		["one that doesn't say its type", local("CONVEX_DEPLOYMENT=happy-otter-1"), {}],
		["one that is only called like a type", local("CONVEX_DEPLOYMENT=dev"), {}],
		["one of the team's own", local("CONVEX_DEPLOYMENT=custom:happy-otter-1"), {}],
		["one of a preview", local("CONVEX_DEPLOYMENT=preview:happy-otter-1"), {}],
		[
			"a key in a file with a byte order mark",
			local("\uFEFFCONVEX_DEPLOY_KEY=prod:b|c2VjcmV0\nCONVEX_DEPLOYMENT=dev:a"),
			{},
		],
		["a key after a colon", local("CONVEX_DEPLOYMENT=dev:a\nCONVEX_DEPLOY_KEY: prod:b|c2VjcmV0"), {}],
		["a key after a non-breaking space", local("CONVEX_DEPLOYMENT=dev:a\n\u00A0CONVEX_DEPLOY_KEY=prod:b|c2VjcmV0"), {}],
		[
			"the one that is left when the terminal empties a key",
			local("CONVEX_DEPLOY_KEY=dev:a|c2VjcmV0\nCONVEX_DEPLOYMENT=custom:happy-otter-1"),
			{ CONVEX_DEPLOY_KEY: "" },
		],
		[
			"the terminal's, whatever the files say",
			local("CONVEX_DEPLOYMENT=dev:a"),
			{ CONVEX_DEPLOYMENT: "prod:happy-otter-1" },
		],
		[
			"the one of .env.local, whatever .env says",
			{ ...local("CONVEX_DEPLOYMENT=prod:happy-otter-1"), ".env": "CONVEX_DEPLOYMENT=dev:a" },
			{},
		],
		["the one of .env", { ...local(""), ".env": "CONVEX_DEPLOYMENT=prod:happy-otter-1" }, {}],
		[
			"the first of the two names of a key",
			CONVEX_APP,
			{ CONVEX_DEPLOY_KEY: "prod:b|c2VjcmV0", CONVEX_DEPLOYMENT_TOKEN: "dev:a|c2VjcmV0" },
		],
	])("isn't one for production: %s", async (_what, files, env) => {
		const { requests } = fakeService();
		const { exitCode, error, commands } = await init(await tempTree(files), [], fakeTools(), env);
		expect([exitCode, commands, requests]).toEqual([1, [], []]);
		expect(error).toMatch(/CONVEX_\w+ doesn't point to a development deployment/);
		expect(error).not.toContain("c2VjcmV0");
	});

	it.each([
		["prod", "prod", 0],
		["custom", "custom", 0],
		["prod", "prod", 1],
		["prod", "\u001b[1mprod\u001b[22m", 0],
	])("isn't one that Convex says is %s, whatever its name says: %#", async (type, written, exitCode) => {
		const { requests } = fakeService();
		const answer = `Environment variable "DEVULTUR_SECRET" not found (on ${written} deployment happy-otter-1)`;
		const tools = fakeTools({ program: () => ({ exitCode, output: answer }) });
		const { error, commands, ...refused } = await init(await tempTree(CONVEX_APP), [], tools);
		expect([refused.exitCode, commands, requests]).toEqual([1, [READ_KEY], []]);
		expect(error).toContain(`Convex uses a ${type} deployment in this folder`);
	});

	it("is the one that Convex says is for development", async () => {
		fakeService();
		const program = deployment({}, [], " (on \u001b[1mdev\u001b[22m deployment \u001b[1mhappy-otter-1\u001b[22m)");
		expect((await init(await tempTree(CONVEX_APP), [], fakeTools({ program }))).exitCode).toBe(0);
	});

	it.each([
		[
			"a development key, before the one of convex dev",
			CONVEX_APP,
			{ CONVEX_DEPLOY_KEY: "dev:quiet-heron-2|c2VjcmV0" },
		],
		[
			"the key of a file, before the one of convex dev",
			local("CONVEX_DEPLOYMENT=prod:a\nCONVEX_DEPLOY_KEY=dev:quiet-heron-2|c2VjcmV0"),
			{},
		],
		["the terminal's, before the ones in the files", CONVEX_APP, { CONVEX_DEPLOYMENT: "dev:quiet-heron-2" }],
		["the one in .env", { ...local(""), ".env": "CONVEX_DEPLOYMENT=dev:quiet-heron-2" }, {}],
		[
			"the one of convex dev, when Convex has to ignore the key",
			local("CONVEX_DEPLOYMENT=dev:quiet-heron-2"),
			{ CONVEX_DEPLOY_KEY: "<ignore_deploy_key>" },
		],
	])("is %s", async (_what, files, env) => {
		fakeService();
		const tools = fakeTools({ program: deployment() });
		const { exitCode, output } = await init(await tempTree(files), [], tools, env);
		expect(exitCode).toBe(0);
		expect(output).toContain("in your Convex deployment, dev:quiet-heron-2.");
		expect(output).not.toContain("c2VjcmV0");
	});

	it.each([
		["CONVEX_DEPLOYMENT=local:local-acme-shop", "local:local-acme-shop", false],
		["CONVEX_DEPLOYMENT=anonymous:anonymous-shop", "anonymous:anonymous-shop", false],
		["CONVEX_DEPLOY_KEY=local:local-acme-shop|c2VjcmV0", "local:local-acme-shop", false],
		["CONVEX_SELF_HOSTED_URL=http://127.0.0.1:3210", "http://127.0.0.1:3210", true],
	])("can be one that isn't in the cloud: %s", async (line, name, isSelfHosted) => {
		fakeService();
		const run = async (variables = {}) => {
			const tools = fakeTools({ program: deployment(variables) });
			return init(await tempTree(local(`${line}\n`)), [], tools);
		};
		const warning = `Check that ${name} isn't the Convex of production`;
		const { exitCode, output } = await run();
		expect(exitCode).toBe(0);
		expect(output).toContain(`in your Convex deployment, ${name}.`);
		expect(output.includes(warning)).toBe(isSelfHosted);
		expect((await run({ DEVULTUR_SECRET: "dvt_live_1" })).output).not.toContain(warning);
	});

	it.each([
		["the value of the next line", local("CONVEX_DEPLOYMENT=\nOTHER=1\n")],
		[
			"one that an empty line hides",
			{ ...local("CONVEX_DEPLOYMENT=\n"), ".env": "CONVEX_DEPLOYMENT=dev:happy-otter-1\n" },
		],
	])("isn't %s", async (_what, files) => {
		fakeService();
		const { commands } = await init(await tempTree(files));
		expect(commands.filter(({ command }) => command.includes(" env "))).toEqual([]);
	});
});

it("needs a Convex that takes a value without showing it, unless there's nothing to save", async () => {
	const { requests } = fakeService();
	const old = { ...CONVEX_APP, "node_modules/convex/package.json": '{ "version": "1.26.2" }' };
	const refused = await init(await tempTree(old), [], fakeTools({ program: deployment() }));
	expect([refused.exitCode, requests]).toEqual([1, []]);
	expect(refused.error).toContain("devultur init needs convex 1.27 or newer");
	const ready = deployment({ DEVULTUR_SECRET: KEY, DEVULTUR_API_URL: "https://media.example.com" });
	expect((await init(await tempTree(old), [], fakeTools({ program: ready }))).exitCode).toBe(0);
});

it("adds the component only when its package is there", async () => {
	fakeService();
	const run = async (dependencies: Record<string, string>) => {
		const app = { ...CONVEX_APP, "package.json": packageJson({ next: "16.0.0", convex: "1.30.0", ...dependencies }) };
		return init(await tempTree(app), ["--no-install"], fakeTools({ program: deployment() }));
	};
	const without = await run({});
	expect([without.exitCode, without.commands.at(-1)]).toEqual([0, SET_KEY]);
	expect(without.output).not.toContain("Add the Devultur component");
	expect(without.output).toContain("  1. Run pnpm add @devultur/convex and then devultur init again");
	const installed = await run({ "@devultur/convex": "1.0.0" });
	expect(installed.commands.at(-1)).toEqual(ADD_COMPONENT);
	expect(installed.output).not.toContain("and then devultur init again");
});

it("says which address the provider needs, and saves the service's in the deployment", async () => {
	fakeService();
	const run = async (variables: Record<string, string>, app: Record<string, string> = CONVEX_APP) =>
		init(await tempTree(app), [], fakeTools({ program: deployment(variables) }), { DEVULTUR_API_URL: "" });
	const connected = await run({});
	expect(connected.commands).toContainEqual({ ...SET_URL, input: "https://media.devultur.app" });
	expect(connected.output).toContain('with baseUrl="https://tienda.devultur.app".');
	const withoutDeployment = await run({}, { ...CONVEX_APP, ".env.local": "" });
	expect(withoutDeployment.output).toContain('with baseUrl="https://tienda.devultur.app".');

	const shared = { DEVULTUR_SECRET: KEY, DEVULTUR_API_URL: "https://media.devultur.app/" };
	expect((await run(shared)).output).toContain('with baseUrl="https://<your project\'s slug>.devultur.app".');
	const own = { DEVULTUR_SECRET: KEY, DEVULTUR_API_URL: "https://media.tienda.com" };
	expect((await run(own)).output).toContain('with baseUrl="https://media.tienda.com".');
});

it("says that the deployment has the address of another project", async () => {
	fakeService({ check: json({ error: "API key does not belong to this project" }, { status: 403 }) });
	const program = deployment({ DEVULTUR_API_URL: "https://otra.devultur.app" });
	const { exitCode, error } = await init(await tempTree(CONVEX_APP), [], fakeTools({ program }));
	expect([exitCode, error]).toEqual([1, expect.stringContaining("https://otra.devultur.app isn't the address")]);
	expect(error).toContain("Change it in DEVULTUR_API_URL of your Convex deployment");
});

it("says to run it again when there's no deployment yet", async () => {
	fakeService();
	const { commands, output } = await init(await tempTree({ ...CONVEX_APP, ".env.local": "" }));
	expect(commands.filter(({ command }) => command.includes(" env "))).toEqual([]);
	expect(output).not.toContain("Save the key in your Convex deployment");
	expect(output).toContain("\nDevultur accepts the key in .env.local.\n");
	expect(output).toContain("and then devultur init again to save the key in it");
});

it("goes on from the key it had saved when the deployment didn't take it", async () => {
	fakeService();
	const root = await tempTree(CONVEX_APP);
	const isSettingUrl = (command: readonly string[]) => command.join(" ").endsWith("env set DEVULTUR_API_URL");
	const program: Program = (command, options) =>
		isSettingUrl(command) ? { exitCode: 1, output: "it broke" } : deployment()(command, options);
	const failed = await init(root, [], fakeTools({ program }));
	expect([failed.exitCode, failed.error]).toEqual([1, expect.stringContaining("Convex didn't save DEVULTUR_API_URL")]);
	// The key goes last: the deployment doesn't look ready until it is.
	expect(failed.commands.at(-1)?.command).toContain("DEVULTUR_API_URL");

	const { requests } = fakeService();
	const again = await init(root, [], fakeTools({ program: deployment() }));
	expect(again.commands).toContainEqual({ command: "pnpm exec convex env set DEVULTUR_SECRET", input: KEY });
	expect(requests.filter(({ path }) => path.startsWith("/v1/cli"))).toEqual([]);
});

it("fails with what the component's installer said", async () => {
	fakeService();
	const program: Program = (command, options) =>
		command.includes("devultur-init") ? { exitCode: 1, output: "it broke" } : deployment()(command, options);
	const { exitCode, error } = await init(await tempTree(CONVEX_APP), [], fakeTools({ program }));
	expect([exitCode, error]).toEqual([1, expect.stringContaining("it broke")]);
});

describe("the answer of a program, and not of a script with its name", () => {
	const CLASSIC = ["yarn exec --silent convex -- env get DEVULTUR_SECRET", "yarn exec --silent devultur-init"];
	const MODERN = [
		"yarn run --silent --binaries-only convex env get DEVULTUR_SECRET",
		"yarn run --silent --binaries-only devultur-init",
	];
	const { "pnpm-lock.yaml": _, ...app } = CONVEX_APP;
	const askedBy = async (files: Record<string, string>, env = {}) => {
		fakeService();
		const root = await tempTree({ ".git/HEAD": "", ...files });
		await cp(await tempTree(app), join(root, "apps/web"), { recursive: true });
		const { commands } = await init(join(root, "apps/web"), [], fakeTools({ program: deployment() }), env);
		return [commands[0]?.command, commands.at(-1)?.command];
	};
	afterEach(() => void vi.restoreAllMocks());

	it.each([
		["# yarn lockfile v1\n", CLASSIC],
		["__metadata:\n  version: 8\n", MODERN],
	])("is what yarn is asked for: %#", async (lockfile, expected) => {
		// The lockfile knows better than who runs the command.
		const env = { npm_config_user_agent: "yarn/1.22.22 npm/? node/v24" };
		expect(await askedBy({ "yarn.lock": lockfile }, env)).toEqual(expected);
	});

	it.each([
		["yarn/1.22.22 npm/? node/v24 linux x64", CLASSIC],
		["yarn/4.1.0 npm/? node/v24 linux x64", MODERN],
	])("is what yarn is asked for before it has a lockfile: %s", async (userAgent, expected) => {
		expect(await askedBy({}, { npm_config_user_agent: userAgent })).toEqual(expected);
	});

	it.each([
		["yarn@1.22.22", CLASSIC[0]],
		["yarn@4.1.0", MODERN[0]],
		["pnpm@10.1.0", READ_KEY.command],
	])("is what %s is asked for when the app names it", async (packageManager, expected) => {
		fakeService();
		const dependencies = { next: "16.0.0", react: "19.2.0", convex: "1.30.0" };
		const named = { ...app, "package.json": packageJson(dependencies, { packageManager }) };
		const { commands } = await init(await tempTree(named), [], fakeTools({ program: deployment() }));
		expect(commands[0]?.command).toBe(expected);
	});

	it("is what yarn finds on Windows only through cmd", async () => {
		vi.spyOn(process, "platform", "get").mockReturnValue("win32");
		expect(await askedBy({ "yarn.lock": "# yarn lockfile v1\n" })).toEqual([
			"yarn exec --silent cmd -- /d /c convex env get DEVULTUR_SECRET",
			"yarn exec --silent cmd -- /d /c devultur-init",
		]);
	});
});
