import { chmod, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	fakeService,
	fakeTools,
	init,
	json,
	KEY,
	KEY_LINES,
	NEXT_APP,
	NOTE,
	packageJson,
	sha256,
} from "./init-test-support";
import { tempTree } from "./test-support";

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe("the connection of the terminal", () => {
	it("sends only the hash of its secret until it picks up the key", async () => {
		const { requests } = fakeService({ claims: [json({ status: "waiting" }), json({ status: "denied" })] });
		await init(await tempTree(NEXT_APP));
		const [start, ...claims] = requests;
		expect(start?.body).toEqual({
			secretHash: expect.stringMatching(/^[0-9a-f]{64}$/),
			deviceName: expect.stringMatching(/^.+@.+$/),
		});
		expect(claims).toHaveLength(2);
		for (const { body } of claims) expect(sha256(String(body.secret))).toBe(start?.body.secretHash);
	});

	it("waits as long as it's told, and through a cut in the network", async () => {
		const busy = json({ error: "slow down" }, { status: 429, headers: { "Retry-After": "7" } });
		fakeService({ claims: [new Error("offline"), busy, json({}, { status: 500 })] });
		const { waits, exitCode } = await init(await tempTree(NEXT_APP));
		expect(waits).toEqual([3000, 7000, 3000]);
		expect(exitCode).toBe(0);
	});

	it("stops waiting when the service hasn't answered for longer than a code lasts", async () => {
		vi.useFakeTimers({ toFake: ["performance"] });
		fakeService({ rest: new Error("offline") });
		// Each question can take half a minute to fail, and that wait counts too.
		const { fetch } = globalThis;
		vi.stubGlobal("fetch", (...request: Parameters<typeof fetch>) => {
			vi.advanceTimersByTime(27_000);
			return fetch(...request);
		});
		const { waits, exitCode, error, hasFile } = await init(await tempTree(NEXT_APP));
		expect(waits).toHaveLength(40);
		expect([exitCode, error]).toEqual([1, expect.stringContaining("The code expired")]);
		expect(hasFile(".env.local")).toBe(false);
	});

	it.each([
		["denied", "refused in the browser"],
		["expired", "The code expired"],
	])("changes nothing when it ends up %s", async (status, message) => {
		fakeService({ claims: [json({ status })] });
		const { exitCode, error, commands, hasFile } = await init(await tempTree(NEXT_APP));
		expect([exitCode, error]).toEqual([1, expect.stringContaining(message)]);
		expect(commands).toEqual([]);
		expect(hasFile(".env.local")).toBe(false);
	});

	it("says why it can't start", async () => {
		fakeService({ start: json({ error: "Too many connection attempts" }, { status: 429 }) });
		expect(await init(await tempTree(NEXT_APP))).toMatchObject({
			exitCode: 1,
			error: expect.stringContaining("(429): Too many connection attempts"),
		});
		fakeService({ start: new Error("offline") });
		expect(await init(await tempTree(NEXT_APP))).toMatchObject({
			exitCode: 1,
			error: expect.stringContaining("https://media.example.com didn't answer (offline)"),
		});
	});

	it("is asked for by name even where the user has none, as in a container", async () => {
		vi.spyOn(os, "userInfo").mockImplementation(() => {
			throw new Error("uv_os_get_passwd returned ENOENT");
		});
		const { requests } = fakeService();
		expect((await init(await tempTree(NEXT_APP))).exitCode).toBe(0);
		expect(requests[0]?.body.deviceName).toBe(os.hostname());
	});
});

describe("where the key goes", () => {
	const WORKER_APP = { ...NEXT_APP, "package.json": packageJson({ hono: "4.0.0" }), ".dev.vars": "TOKEN=1" };

	it("goes to the file the app reads, after what it already had", async () => {
		fakeService();
		const worker = await init(await tempTree(WORKER_APP));
		expect(await worker.file(".dev.vars")).toBe(`TOKEN=1\n${KEY_LINES}`);
		expect(worker.hasFile(".env.local")).toBe(false);
		// `next dev` never reads `.dev.vars`: there it belongs to who deploys the app.
		const next = await init(await tempTree({ ...NEXT_APP, ".dev.vars": "NEXTJS_ENV=development" }));
		expect(await next.file(".env.local")).toBe(KEY_LINES);
		expect(await next.file(".dev.vars")).toBe("NEXTJS_ENV=development");
	});

	it.each([
		["TanStack Start", { "@tanstack/react-start": "1.150.0", vite: "8.0.0" }, ".env.local"],
		[
			"TanStack Start on Workers",
			{ "@tanstack/react-start": "1.150.0", vite: "8.0.0", "@cloudflare/vite-plugin": "1.0.0" },
			".dev.vars",
		],
		["a Worker whose pages Vite builds", { hono: "4.0.0", vite: "8.0.0", wrangler: "4.0.0" }, ".dev.vars"],
	])("goes to .dev.vars only when its dev server reads it: %s", async (_what, dependencies, expected) => {
		fakeService();
		const { file, output } = await init(await tempTree({ "package.json": packageJson(dependencies), ".dev.vars": "" }));
		expect(await file(expected)).toBe(KEY_LINES);
		expect(output).not.toContain("Make sure that your server reads");
	});

	it("goes to the end when the app would read another line than the one that is completed", async () => {
		fakeService();
		// An editor of Windows saved it: the space before the name isn't one in UTF-8, which is how the app reads the file.
		const text = "\xA0DEVULTUR_SECRET=dvt_live_1\n";
		const root = await tempTree(NEXT_APP);
		await writeFile(join(root, ".env.local"), Buffer.from(text, "latin1"));
		await init(root);
		expect(await readFile(join(root, ".env.local"), "latin1")).toBe(`${text}${KEY_LINES}`);

		// The other way around: only the app sees the second one, and it's the one that counts.
		const twice = "DEVULTUR_SECRET=\n\u00A0DEVULTUR_SECRET=\n";
		const { file } = await init(await tempTree({ ...NEXT_APP, ".env.local": twice }));
		expect(await file(".env.local")).toBe(`${twice}${KEY_LINES}`);
	});

	it.each([
		["an empty variable with a space", "VITE_TITLE= \n"],
		["an empty variable with a space and a line to complete", "VITE_TITLE= \n\nexport DEVULTUR_SECRET=\n"],
		["an indented line to complete", "VITE_TITLE=\n  DEVULTUR_SECRET=\n"],
		["a byte order mark", "\uFEFFDEVULTUR_SECRET=\nVITE_TITLE=\n"],
	])("is nobody else's value for the parser of Node, after %s", async (_what, text) => {
		fakeService();
		const { file } = await init(await tempTree({ ...NEXT_APP, ".env.local": text }));
		const saved = await file(".env.local");
		expect(parseEnv(saved)).toMatchObject({ VITE_TITLE: "", DEVULTUR_SECRET: KEY });
		// Some versions of Node join a comment without an `=` to the line that follows.
		expect(saved).toContain(
			KEY_LINES.replace("DEVULTUR_SECRET=", text.includes("export") ? "export DEVULTUR_SECRET=" : "DEVULTUR_SECRET="),
		);
	});

	it("is the plan's, and in Next the production key stays the one of a build", async () => {
		fakeService();
		const worker = await init(await tempTree(WORKER_APP), ["--dry-run"]);
		expect(worker.output).toContain("  - Save the project's API key in .dev.vars, out of git.\n");
		const production = { ...NEXT_APP, ".env.production": "DEVULTUR_SECRET=dvt_live_1" };
		const next = await init(await tempTree(production));
		expect(next.output).toContain("  - Save the project's API key in .env.development.local, out of git.\n");
		expect(await next.file(".env.development.local")).toBe(KEY_LINES);
		expect(next.hasFile(".env.local")).toBe(false);
	});

	it("isn't one that another file hides", async () => {
		fakeService();
		const empty = "DEVULTUR_SECRET=\n";
		const same = await init(await tempTree({ ...NEXT_APP, ".env.development.local": empty }));
		expect(await same.file(".env.development.local")).toBe(KEY_LINES);
		// Vite puts the ones of the mode before `.env.local`; Next, after it.
		const VITE_APP = { ...NEXT_APP, "package.json": packageJson({ vite: "8.0.0" }), ".env.development": empty };
		expect(await (await init(await tempTree(VITE_APP))).file(".env.development.local")).toBe(KEY_LINES);
		const next = await init(await tempTree({ ...NEXT_APP, ".env.development": empty }));
		expect(await next.file(".env.local")).toBe(KEY_LINES);
	});

	it("completes the line of an example", async () => {
		fakeService();
		const twice = await init(await tempTree({ ...NEXT_APP, ".env.local": "DEVULTUR_SECRET=\nDEVULTUR_SECRET=\n" }));
		expect(await twice.file(".env.local")).toBe(`DEVULTUR_SECRET=\n${KEY_LINES}`);
		const example = await init(await tempTree({ ...NEXT_APP, ".env.local": "A=1\nDEVULTUR_SECRET=\nB=2\n" }));
		expect(await example.file(".env.local")).toBe(`A=1\n${KEY_LINES}B=2\n`);
		const written = "export DEVULTUR_SECRET= # your key\n";
		const commented = await init(await tempTree({ ...NEXT_APP, ".env.local": written }));
		expect(await commented.file(".env.local")).toBe(`${NOTE}export DEVULTUR_SECRET=${KEY} # your key\n`);
	});

	it.each(['"', "'", "`"])("isn't confused by a value with several lines between %s", async (quote) => {
		fakeService();
		const pem = `PRIVATE_KEY=${quote}-----BEGIN \\${quote}\nDEVULTUR_SECRET=dvt_live_1\nEND-----${quote}\n`;
		const { file } = await init(await tempTree({ ...NEXT_APP, ".env.local": pem }));
		expect(await file(".env.local")).toBe(`${pem}${KEY_LINES}`);
	});

	it.each(["TILDE=á\r\n", "DEVULTUR_SECRET=\nTILDE=á"])("keeps the rest of the file byte by byte", async (text) => {
		fakeService();
		const root = await tempTree(NEXT_APP);
		const before = Buffer.from(text, "latin1");
		await writeFile(join(root, ".env.local"), before);
		await init(root);
		const after = await readFile(join(root, ".env.local"), "latin1");
		expect(after).toBe(text.includes("SECRET") ? `${KEY_LINES}TILDE=á` : `${text}${KEY_LINES}`);
	});

	it("is out of git with a .gitignore of Windows", async () => {
		fakeService();
		const { file } = await init(await tempTree({ ...NEXT_APP, ".gitignore": "node_modules\r\n.env.local\r\n" }));
		expect(await file(".gitignore")).toBe("node_modules\r\n.env.local\r\n");
	});

	it("doesn't touch .gitignore when git already ignores it", async () => {
		fakeService();
		const { file, output } = await init(await tempTree(NEXT_APP), [], fakeTools({ isIgnored: true }));
		expect(await file(".gitignore")).toBe("node_modules");
		expect(output).toContain("is in .env.local.");
	});

	it("adds it to .gitignore when git says it isn't ignored, whatever the file seems to say", async () => {
		fakeService();
		const undone = ".env.local\n!.env.local\n";
		const { file } = await init(await tempTree({ ...NEXT_APP, ".gitignore": undone }));
		expect(await file(".gitignore")).toBe(`${undone}.env.local\n`);
	});

	it("is out of git even when git doesn't answer", async () => {
		fakeService();
		const silent = () => fakeTools({ doesGitAnswer: false });
		const repository = await init(await tempTree({ ...NEXT_APP, ".git/HEAD": "" }), [], silent());
		expect(await repository.file(".gitignore")).toBe("node_modules\n.env.local\n");
		expect(repository.output).toContain("Git couldn't say if .env.local is already in it.");

		const listed = { ...NEXT_APP, ".gitignore": "node_modules\r\n.env.local\r\n" };
		const alreadyThere = await init(await tempTree(listed), [], silent());
		expect(await alreadyThere.file(".gitignore")).toBe(listed[".gitignore"]);
		// A folder that isn't a repository has nothing to check.
		expect(alreadyThere.output).not.toContain("Git couldn't say");
	});

	it("is out of git where the file really is, when the app has a link to it", async () => {
		fakeService();
		const root = await tempTree({ "shared/env": "A=1\n", "app/package.json": NEXT_APP["package.json"] });
		await symlink("../shared/env", join(root, "app/.env.local"));
		const { gitCalls, exitCode } = await init(join(root, "app"));
		expect(exitCode).toBe(0);
		expect(new Set(gitCalls.map(({ cwd }) => cwd.replace(/.*\//, "")))).toEqual(new Set(["shared"]));
		expect(new Set(gitCalls.map(({ command }) => command.split(" ").at(-1)))).toEqual(new Set(["env"]));
		expect(await readFile(join(root, "shared/env"), "utf8")).toBe(`A=1\n${KEY_LINES}`);
		expect(await readFile(join(root, "shared/.gitignore"), "utf8")).toBe("env\n");
	});

	it("doesn't leave a .gitignore in a folder that isn't the app's nor a repository's", async () => {
		fakeService();
		const root = await tempTree({ "shared/env": "A=1\n", "app/package.json": NEXT_APP["package.json"] });
		await symlink("../shared/env", join(root, "app/.env.local"));
		const outside = await init(join(root, "app"), [], fakeTools({ doesGitAnswer: false }));
		expect(outside.exitCode).toBe(0);
		expect(await readdir(join(root, "shared"))).toEqual(["env"]);
		// The app's own folder may become a repository later.
		const app = await init(await tempTree(NEXT_APP), [], fakeTools({ doesGitAnswer: false }));
		expect(await app.file(".gitignore")).toBe("node_modules\n.env.local\n");
	});

	it("doesn't ask for a key when git doesn't ignore its file, even with a line in .gitignore", async () => {
		const { requests } = fakeService();
		const root = await tempTree({ ...NEXT_APP, ".gitignore-shared": "node_modules\n" });
		await rm(join(root, ".gitignore"));
		await symlink(".gitignore-shared", join(root, ".gitignore"));
		for (let time = 0; time < 2; time++) {
			const { exitCode, error, hasFile } = await init(root);
			expect([exitCode, error]).toEqual([1, expect.stringContaining(`Git doesn't ignore ${join(root, ".env.local")}`)]);
			expect([requests, hasFile(".env.local")]).toEqual([[], false]);
		}
		expect(await readFile(join(root, ".gitignore-shared"), "utf8")).toBe("node_modules\n.env.local\n");
	});

	it.each(["node_modules\n", "node_modules\n.env.local\n"])(
		"is out of git also when somebody undoes .gitignore while it waits: %#",
		async (gitignore) => {
			fakeService({ claims: [json({ status: "waiting" })] });
			const root = await tempTree({ ...NEXT_APP, ".gitignore": gitignore });
			const tools = fakeTools();
			tools.tools.sleep = () => writeFile(join(root, ".gitignore"), "node_modules\n");
			const { exitCode, file, output } = await init(root, [], tools);
			expect([exitCode, await file(".gitignore")]).toEqual([0, "node_modules\n.env.local\n"]);
			expect(output).toContain("is in .env.local, now in .gitignore.");
		},
	);

	it("isn't saved in a file that got into git while it waited", async () => {
		fakeService({ claims: [json({ status: "waiting" })] });
		const { tools, ...rest } = fakeTools();
		const { run } = tools;
		tools.sleep = async () => {
			tools.run = (command, options) =>
				command[1] === "ls-files" ? Promise.resolve({ exitCode: 0, stdout: "", output: "" }) : run(command, options);
		};
		const { exitCode, error, hasFile } = await init(await tempTree(NEXT_APP), [], { tools, ...rest });
		expect([exitCode, hasFile(".env.local")]).toEqual([1, false]);
		expect(error).toContain("is already in git");
		expect(error).toContain('The new key "CLI sam@laptop" of Tienda wasn\'t saved');
	});

	it("doesn't ask for a key it couldn't save", async () => {
		const { requests } = fakeService();
		const broken = await tempTree(NEXT_APP);
		await symlink("../shared/env", join(broken, ".env.local"));
		const link = await init(broken);
		expect([link.exitCode, link.error]).toEqual([1, expect.stringContaining("is a link to a file that doesn't exist")]);

		for (const [file, content] of [
			[".gitignore", "node_modules"],
			[".env.local", "A=1"],
		] as const) {
			const root = await tempTree({ ...NEXT_APP, [file]: content });
			await chmod(join(root, file), 0o444);
			const locked = await init(root);
			expect([locked.exitCode, locked.error]).toEqual([
				1,
				expect.stringContaining(`${file} can't be written (EACCES)`),
			]);
			expect(await locked.file(file)).toBe(content);
		}

		const unreadable = await tempTree({ ...NEXT_APP, ".env.local": "A=1" });
		await chmod(join(unreadable, ".env.local"), 0o222);
		expect((await init(unreadable)).error).toContain(".env.local can't be written (EACCES)");
		const folder = await init(await tempTree({ ...NEXT_APP, ".env.local/a": "" }));
		expect([folder.exitCode, folder.error]).toEqual([1, expect.stringContaining(".env.local isn't a file")]);
		expect(requests).toEqual([]);
	});

	it.each([
		["the file", ".env.local"],
		["another file the app reads", ".env"],
	])("doesn't replace one that somebody saved in %s while it waited", async (_what, path) => {
		fakeService({ claims: [json({ status: "waiting" })] });
		const root = await tempTree(NEXT_APP);
		const tools = fakeTools();
		tools.tools.sleep = () => writeFile(join(root, path), "DEVULTUR_SECRET=dvt_test_theirs\n");
		const { exitCode, error, file, commands } = await init(root, [], tools);
		expect([exitCode, commands]).toEqual([1, []]);
		expect(error).toContain(`There's a DEVULTUR_SECRET in ${path} now, so it wasn't changed.`);
		expect(error).toContain('The new key "CLI sam@laptop" of Tienda wasn\'t saved');
		expect(await file(path)).toBe("DEVULTUR_SECRET=dvt_test_theirs\n");
	});

	it("doesn't ask for a key that would end up in git", async () => {
		const { requests } = fakeService();
		const { exitCode, error, hasFile } = await init(await tempTree(NEXT_APP), [], fakeTools({ isTracked: true }));
		expect([exitCode, error]).toEqual([1, expect.stringContaining("git rm --cached .env.local")]);
		expect([requests, hasFile(".env.local")]).toEqual([[], false]);
	});

	it.each([
		"DEVULTUR_SECRET=my-own-worker-secret",
		'DEVULTUR_SECRET="#my-own-worker-secret"',
		"DEVULTUR_SECRET=' #my-own-worker-secret'",
		"DEVULTUR_SECRET=`#my-own-worker-secret`",
		// A header doesn't accept it, and the error of `fetch` would show it.
		'DEVULTUR_SECRET="dvt_live_1\nmy-own-worker-secret"',
	])("doesn't replace a credential that isn't an API key: %s", async (text) => {
		const { requests } = fakeService();
		const { exitCode, error, file } = await init(await tempTree({ ...NEXT_APP, ".env.local": text }));
		expect([exitCode, error]).toEqual([1, expect.stringContaining("DEVULTUR_SECRET in .env.local isn't")]);
		expect(error).not.toContain("my-own-worker-secret");
		expect([requests, await file(".env.local")]).toEqual([[], text]);
	});

	it("doesn't call a live key a test one", async () => {
		fakeService();
		const live = await init(await tempTree({ ...NEXT_APP, ".env.local": "DEVULTUR_SECRET=dvt_live_1" }));
		expect(live).toMatchObject({ exitCode: 0, output: expect.not.stringContaining("This is a test key") });
	});

	it.each([
		[NEXT_APP, ".env", "DEVULTUR_SECRET=dvt_test_old # tienda"],
		[NEXT_APP, ".env.local", 'export DEVULTUR_SECRET="dvt_test_old"'],
		[NEXT_APP, ".env.development.local", "DEVULTUR_SECRET=dvt_test_old"],
		[WORKER_APP, ".dev.vars", "OTHER=1\nDEVULTUR_SECRET = 'dvt_test_old' "],
		[NEXT_APP, ".env", "DEVULTUR_SECRET=dvt_test_older\nDEVULTUR_SECRET=dvt_test_old"],
		[NEXT_APP, ".env.local", "\uFEFFDEVULTUR_SECRET=dvt_test_old"],
		[NEXT_APP, ".env.local", "OTHER: 1\r\nDEVULTUR_SECRET: dvt_test_old\r\n"],
		// A non-breaking space, from copying and pasting.
		[NEXT_APP, ".env.local", "\u00A0DEVULTUR_SECRET=dvt_test_old"],
		[NEXT_APP, ".env.local", "DEVULTUR_SECRET\u00A0=\u00A0dvt_test_old\u00A0"],
	])("uses the one the app already has", async (app, path, content) => {
		const { requests } = fakeService();
		await init(await tempTree({ ...app, [path]: content }));
		expect(requests.map(({ authorization }) => authorization)).toEqual(["Bearer dvt_test_old"]);
	});
});

it("doesn't use a key that an empty line hides from the app", async () => {
	const { requests } = fakeService();
	const app = { ...NEXT_APP, ".env.local": "DEVULTUR_SECRET=\n", ".env": "DEVULTUR_SECRET=dvt_test_old\n" };
	const { file } = await init(await tempTree(app));
	expect(await file(".env.local")).toBe(KEY_LINES);
	expect(requests.at(-1)?.authorization).toBe(`Bearer ${KEY}`);
});

describe("a key that is only in the terminal", () => {
	const env = { DEVULTUR_SECRET: "dvt_test_exported" };
	const note = "Your app uses the DEVULTUR_SECRET in this terminal, so no key is saved in its files.";

	it("is the one the app uses, over the ones in its files, and the plan says so", async () => {
		const { requests } = fakeService();
		const app = { ...NEXT_APP, ".env.local": "DEVULTUR_SECRET=dvt_live_1" };
		const { exitCode, output, file } = await init(await tempTree(app), [], fakeTools(), env);
		expect(exitCode).toBe(0);
		expect(requests.map(({ authorization }) => authorization)).toEqual(["Bearer dvt_test_exported"]);
		expect(output).toContain(note);
		expect(output).not.toContain("Connect it");
		expect(output).not.toContain("dvt_test_exported");
		expect(await file(".env.local")).toBe(app[".env.local"]);
	});

	it("doesn't connect an app that would use an empty one", async () => {
		const { requests } = fakeService();
		const { exitCode, error } = await init(await tempTree(NEXT_APP), [], fakeTools(), { DEVULTUR_SECRET: "" });
		expect([exitCode, requests]).toEqual([1, []]);
		expect(error).toContain("DEVULTUR_SECRET is empty in this terminal, and your app would use that one.");
	});

	it("says how to connect the app again when it isn't good", async () => {
		fakeService({ check: json({ error: "Invalid API key" }, { status: 401 }) });
		const { error } = await init(await tempTree(NEXT_APP), [], fakeTools(), env);
		expect(error).toContain(
			"doesn't accept the key in this terminal: Invalid API key. To connect the app again, unset",
		);
	});

	it("never gets to a Worker", async () => {
		fakeService();
		const worker = { "package.json": packageJson({ hono: "4.0.0" }), ".dev.vars": "TOKEN=1\n" };
		const { output, file } = await init(await tempTree(worker), [], fakeTools(), env);
		expect(output).not.toContain(note);
		expect(await file(".dev.vars")).toBe(`TOKEN=1\n${KEY_LINES}`);
		expect((await init(await tempTree(worker), [], fakeTools(), { DEVULTUR_SECRET: "" })).exitCode).toBe(0);
	});
});

describe("SvelteKit with a .dev.vars", () => {
	const KIT_APP = { "package.json": packageJson({ "@sveltejs/kit": "2.0.0" }), ".dev.vars": "TOKEN=1\n" };

	it("gets its key there, and the step to read it", async () => {
		fakeService();
		const { file, output } = await init(await tempTree(KIT_APP));
		expect(await file(".dev.vars")).toBe(`TOKEN=1\n${KEY_LINES}`);
		expect(output).toContain("Make sure that your server reads the DEVULTUR_SECRET in .dev.vars.");
	});

	it("keeps the one that it reads from another file", async () => {
		const { requests } = fakeService();
		const { file } = await init(await tempTree({ ...KIT_APP, ".env": "DEVULTUR_SECRET=dvt_test_old" }));
		expect(requests.map(({ authorization }) => authorization)).toEqual(["Bearer dvt_test_old"]);
		expect(await file(".dev.vars")).toBe("TOKEN=1\n");
	});
});

it("gives a Worker its own key when only a file it doesn't read has one", async () => {
	const { requests } = fakeService();
	const worker = {
		"package.json": packageJson({ hono: "4.0.0" }),
		".dev.vars": "",
		".env.local": "DEVULTUR_SECRET=dvt_test_old",
	};
	const { file } = await init(await tempTree(worker));
	expect(await file(".dev.vars")).toBe(KEY_LINES);
	expect(requests.at(-1)?.authorization).toBe(`Bearer ${KEY}`);
});

describe("the package manager", () => {
	it.each([
		["the one package.json names", { "package.json": packageJson({}, { packageManager: "yarn@4.1.0" }) }, "yarn add"],
		["the one of its lockfile", { "package.json": packageJson({}), "bun.lock": "" }, "bun add"],
		["npm when nothing says it", { "package.json": packageJson({}) }, "npm install"],
		["pnpm in the root of a workspace", { ...NEXT_APP, "pnpm-workspace.yaml": "" }, "pnpm add --workspace-root"],
	])("is %s", async (_name, files, expected) => {
		fakeService();
		const { commands } = await init(await tempTree(files as Record<string, string>));
		expect(commands.at(-1)?.command).toContain(`${expected} @devultur/cloud`);
	});

	it("is the one that ran the command, or the one of the monorepo", async () => {
		fakeService();
		const lonely = await init(await tempTree({ "package.json": packageJson({}) }), [], fakeTools(), {
			npm_config_user_agent: "pnpm/10.1.0 npm/? node/v24",
		});
		expect(lonely.commands.at(-1)?.command).toContain("pnpm add");
		const monorepo = await tempTree({ "yarn.lock": "", "apps/web/package.json": packageJson({}) });
		expect((await init(join(monorepo, "apps/web"))).commands.at(-1)?.command).toContain("yarn add");
	});
});
