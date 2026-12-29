import { DEFAULT_API_BASE_URL } from "@devultur/cloud";
import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	CONNECTED,
	fakeService,
	fakeTools,
	init,
	json,
	KEY,
	KEY_LINES,
	NEXT_APP,
	packageJson,
} from "./init-test-support";
import { tempTree } from "./test-support";

const START_APP = {
	"package.json": packageJson({ "@tanstack/react-start": "^1.133.0", react: "19.2.0" }),
	"tsconfig.json": "{}",
	"package-lock.json": "{}",
	"src/routes/index.tsx": "",
};
const ROUTERS = [
	["Next.js", NEXT_APP, "lib/media.ts"],
	["TanStack Start", START_APP, "src/lib/media.ts"],
] as const;
/** The default one: the other tests name another. */
const DEFAULT_SERVICE = { DEVULTUR_API_URL: "" };
const NEXT_FILES = ["app/api/media/upload/route.ts", "app/devultur/page.tsx", "lib/media.ts"];
const GUIDE = "https://docs.devultur.com/getting-started/";

afterEach(() => void vi.unstubAllGlobals());

describe("devultur init", () => {
	it("leaves a Next.js app ready: key, packages and example", async () => {
		const service = fakeService();
		const root = await tempTree(NEXT_APP);
		const { exitCode, output, file, commands, openedUrls, error } = await init(root);

		expect({ exitCode, error }).toEqual({ exitCode: 0, error: "" });
		expect(await file(".env.local")).toBe(KEY_LINES);
		expect((await stat(join(root, ".env.local"))).mode & 0o777).toBe(0o600);
		expect(await file(".gitignore")).toBe("node_modules\n.env.local\n");
		expect(commands).toEqual([{ command: "pnpm add @devultur/cloud @devultur/react" }]);
		for (const path of NEXT_FILES) expect(await file(path)).toContain("media");
		expect(openedUrls).toEqual(["https://dash.example.com/auth/cli?code=BCDF-GHJK"]);
		expect(output).toContain("BCDF-GHJK");
		expect(output).toContain('Connected to Tienda. The key "CLI sam@laptop" is in .env.local, now in .gitignore.');
		expect(output).toContain("app/api/media/upload/route.ts. Until you change it");
		expect(output).not.toContain(KEY);
		// It reads with the key and leaves nothing in the project.
		const withKey = service.requests.filter(({ authorization }) => authorization === `Bearer ${KEY}`);
		expect(withKey.map(({ method, path }) => `${method} ${path}`)).toEqual(["GET /v1/assets"]);
	});

	it("puts the example of TanStack Start in src/, with the app's package manager", async () => {
		fakeService();
		const { file, commands, output } = await init(await tempTree(START_APP));
		for (const path of ["src/routes/devultur.tsx", "src/routes/api/media/upload.ts", "src/lib/media.ts"]) {
			expect(await file(path)).toContain("media");
		}
		expect(output).toContain("Decide who can upload in src/routes/api/media/upload.ts.");
		expect(commands.at(-1)?.command).toBe("npm install @devultur/cloud @devultur/react");
	});

	it.each(ROUTERS)(
		"writes the project's address in the router of %s, and knows the file again",
		async (_name, app, router) => {
			fakeService();
			const root = await tempTree(app);
			const { file, output } = await init(root, [], fakeTools(), DEFAULT_SERVICE);
			expect(await file(router)).toContain(
				'createMediaRouter({\n\tapiKey: process.env.DEVULTUR_SECRET ?? "",\n\tbaseUrl: "https://tienda.devultur.app",\n});',
			);
			expect(output).toContain("Connected to Tienda, at https://tienda.devultur.app.");
			expect(output).not.toContain("public files");

			const again = await init(root, [], fakeTools(), DEFAULT_SERVICE);
			for (const text of [`Create ${router}`, "already exists", "public files"])
				expect(again.output).not.toContain(text);
		},
	);

	it.each(ROUTERS)("says what public files need while the router of %s has no address", async (_name, app, router) => {
		fakeService();
		const root = await tempTree({ ...app, ".env.local": `DEVULTUR_SECRET=${KEY}` });
		const step = `If you'll have public files, add your project's address to ${router}: baseUrl: `;
		const { file, output } = await init(root);
		expect(await file(router)).not.toContain("baseUrl");
		expect(output).toContain(`${step}"https://<your project's slug>.devultur.app".`);
		// The router is there from now on, like the one of an earlier version.
		expect((await init(root)).output).toContain(step);
		await rm(join(root, ".env.local"));
		const connected = await init(root, [], fakeTools(), DEFAULT_SERVICE);
		expect(connected.output).toContain(`${step}"https://tienda.devultur.app".`);
	});

	it("says which address to change when it connects the app to another project", async () => {
		fakeService();
		const root = await tempTree(NEXT_APP);
		await init(root, [], fakeTools(), DEFAULT_SERVICE);
		await rm(join(root, ".env.local"));
		const { requests } = fakeService({
			rest: json({ ...CONNECTED, project: { name: "Otra", slug: "otra" } }),
			check: json({ error: "API key does not belong to this project" }, { status: 403 }),
		});
		const { exitCode, output, error } = await init(root, [], fakeTools(), DEFAULT_SERVICE);
		expect([exitCode, requests.at(-1)?.host]).toEqual([1, "tienda.devultur.app"]);
		expect(output).toContain("Connected to Otra, at https://otra.devultur.app.");
		expect(error).toContain("https://tienda.devultur.app isn't the address of the project of the key in .env.local");
		expect(error).toContain("Change it in lib/media.ts and run devultur init again.");
	});

	it("does only what is missing when it runs again", async () => {
		const root = await tempTree(NEXT_APP);
		fakeService();
		await init(root);
		const { requests } = fakeService();
		const installed = packageJson({ next: "16.0.0", "@devultur/cloud": "1.0.0", "@devultur/react": "1.0.0" });
		const again = await init(
			await tempTree({ ...NEXT_APP, "package.json": installed, ".env.local": `DEVULTUR_SECRET=${KEY}` }),
		);
		expect(again.commands).toEqual([]);
		expect(requests.filter(({ path }) => path.startsWith("/v1/cli"))).toEqual([]);

		const same = await init(root);
		expect(same.output.split("\n").filter((line) => line.startsWith("  - Create"))).toEqual([]);
		expect(same.output).not.toContain("The example isn't added");
		expect(same.output).toContain("open /devultur");
		expect(same.exitCode).toBe(0);
	});

	it("shows the plan and changes nothing with --dry-run", async () => {
		const { requests } = fakeService();
		const root = await tempTree(NEXT_APP);
		const { exitCode, output, commands, hasFile } = await init(root, ["--dry-run"]);
		expect(exitCode).toBe(0);
		expect(output.split("\n")).toEqual([
			"devultur init will do this in tienda-web (Next.js):",
			"  - Connect it to a project in your Devultur account. You choose the project in the browser.",
			"  - Save the project's API key in .env.local, out of git.",
			"  - Check that Devultur accepts the key.",
			"  - Run pnpm add @devultur/cloud @devultur/react",
			...NEXT_FILES.map((path) => `  - Create ${path}`),
		]);
		expect([requests, commands]).toEqual([[], []]);
		expect(hasFile(".env.local")).toBe(false);
	});

	it("asks before it changes anything, and without a terminal needs --yes", async () => {
		const { requests } = fakeService();
		const root = await tempTree(NEXT_APP);
		const declined = await init(root, [], fakeTools({ answer: false }));
		expect(declined).toMatchObject({ exitCode: 1, commands: [] });
		const unattended = await init(root, [], fakeTools({ isInteractive: false }));
		expect(unattended).toMatchObject({ exitCode: 2, commands: [], questions: [] });
		expect(unattended.error).toContain("--yes");
		expect(requests).toEqual([]);

		const confirmed = await init(root, ["--yes"], fakeTools({ isInteractive: false }));
		expect(confirmed).toMatchObject({ exitCode: 0, questions: [] });
	});

	it("leaves out the packages and the example when asked", async () => {
		fakeService();
		const { commands, hasFile, output } = await init(await tempTree(NEXT_APP), ["--no-install", "--no-example"]);
		expect(commands).toEqual([]);
		expect(hasFile("lib/media.ts")).toBe(false);
		expect(output).toContain("  1. Run pnpm add @devultur/cloud @devultur/react\n");
		expect(output).toContain(GUIDE);
		const installed = { next: "16.0.0", "@devultur/cloud": "1.0.0" };
		const ready = await init(await tempTree({ ...NEXT_APP, "package.json": packageJson(installed) }), ["--no-install"]);
		expect(ready.output).toContain("  1. Start your app");
	});

	it("says how to use it when the folder or an option is wrong", async () => {
		expect(await init(await tempTree({}))).toMatchObject({
			exitCode: 2,
			error: expect.stringContaining("There's no package.json"),
		});
		// Some editors of Windows start the file with a mark.
		const marked = { ...NEXT_APP, "package.json": `\uFEFF${NEXT_APP["package.json"]}` };
		expect((await init(await tempTree(marked), ["--dry-run"])).output).toContain("tienda-web (Next.js)");
		expect(await init(await tempTree({ "package.json": "{" }))).toMatchObject({
			exitCode: 2,
			error: expect.stringContaining("The package.json in this folder isn't valid JSON"),
		});
		const { exitCode, error } = await init(await tempTree(NEXT_APP), ["--force"]);
		expect([exitCode, error]).toEqual([2, expect.stringContaining("Usage: devultur init")]);
	});

	it("talks to Devultur when nothing says another service", async () => {
		const { requests } = fakeService();
		await init(await tempTree(NEXT_APP), [], fakeTools(), { DEVULTUR_API_URL: "" });
		const hosts = new Set(requests.map(({ host }) => host));
		expect(hosts).toEqual(new Set([new URL(DEFAULT_API_BASE_URL).host, "tienda.devultur.app"]));
	});

	it("leaves alone a file that somebody created while it waited", async () => {
		fakeService({ claims: [json({ status: "waiting" })] });
		const root = await tempTree(NEXT_APP);
		const tools = fakeTools();
		tools.tools.sleep = async () => {
			await mkdir(join(root, "lib"));
			await writeFile(join(root, "lib/media.ts"), "// theirs");
		};
		const { exitCode, output, file, hasFile } = await init(root, [], tools);
		expect(exitCode).toBe(0);
		expect(await file("lib/media.ts")).toBe("// theirs");
		expect(hasFile("app/devultur/page.tsx")).toBe(false);
		expect(output).toContain("The example wasn't added, because lib/media.ts already exists.");
		expect(output).not.toContain("open /devultur");
		expect(output).toContain(GUIDE);
	});

	it("completes half an example, and doesn't complain of its own files", async () => {
		fakeService();
		const root = await tempTree(NEXT_APP);
		await init(root);
		await rm(join(root, "lib/media.ts"));
		const { output, hasFile } = await init(root);
		expect(output).toContain("Created lib/media.ts.");
		expect(hasFile("lib/media.ts")).toBe(true);

		// With nothing to add, another file with one of its URLs is none of its business.
		await mkdir(join(root, "pages"));
		await writeFile(join(root, "pages/devultur.tsx"), "");
		expect((await init(root)).output).not.toContain("The example");
	});

	it("keeps the key when the packages don't install, to go on from there", async () => {
		fakeService();
		const root = await tempTree(NEXT_APP);
		const noisy = Array.from({ length: 40 }, (_, index) => `line ${index}`).join("\n");
		const program = () => ({ exitCode: 1, output: `${noisy}\nERR_PNPM_NO_MATCH` });
		const { exitCode, error, file, hasFile } = await init(root, [], fakeTools({ program }));
		expect(exitCode).toBe(1);
		expect(error).toContain("pnpm add @devultur/cloud @devultur/react failed");
		expect(error).toContain("ERR_PNPM_NO_MATCH");
		expect(error).not.toContain("line 5\n");
		expect(await file(".env.local")).toContain(KEY);
		expect(hasFile("lib/media.ts")).toBe(false);
	});
});

describe("the check of the key", () => {
	const checkWith = async (check: Response | Error) => {
		fakeService({ check });
		return init(await tempTree({ ...NEXT_APP, ".env.local": `DEVULTUR_SECRET=${KEY}` }));
	};

	it("accepts a key that can't list the project's files", async () => {
		for (const code of ["insufficient_scope", "path_outside_prefix"]) {
			expect(await checkWith(json({ error: "No", code }, { status: 403 }))).toMatchObject({ exitCode: 0, error: "" });
		}
	});

	it("says how to connect the app again when the key no longer works", async () => {
		const { exitCode, error } = await checkWith(json({ error: "Invalid API key" }, { status: 401 }));
		expect(exitCode).toBe(1);
		expect(error).toContain("https://media.example.com doesn't accept the key in .env.local: Invalid API key.");
		expect(error).toContain("remove that line and run devultur init");
	});

	it.each([
		["is failing", json({ error: "Key validation failed" }, { status: 500 }), "couldn't be checked: Key validation"],
		["refuses the project", json({ error: "Foreign key" }, { status: 403 }), "couldn't be checked: Foreign key"],
		["can't be reached", new Error("offline"), "didn't answer when the key was checked: offline"],
	])("doesn't blame the key when the service %s", async (_name, check, message) => {
		const { exitCode, error } = await checkWith(check);
		expect([exitCode, error]).toEqual([1, expect.stringContaining(message)]);
		expect(error).not.toContain("remove that line");
	});
});

describe("a Worker that declares its variables in cloudflare.config.ts", () => {
	const DECLARE = "1. Add DEVULTUR_SECRET: bindings.secret() to env in cloudflare.config.ts, if it isn't there.";
	const CONFIG = { "cloudflare.config.ts": "export default {};" };
	const HONO_APP = { "package.json": packageJson({ hono: "4.0.0" }), "tsconfig.json": "{}" };

	it.each([
		["with the example", START_APP],
		["without it", HONO_APP],
	])("is told to declare the key first, %s", async (_what, app) => {
		fakeService();
		expect((await init(await tempTree({ ...app, ...CONFIG }))).output).toContain(DECLARE);
		expect((await init(await tempTree(app))).output).not.toContain("cloudflare.config.ts");
	});
});

describe("an app the example doesn't fit", () => {
	const without = (name: string, files: Record<string, string> = NEXT_APP) =>
		Object.fromEntries(Object.entries(files).filter(([path]) => path !== name));
	const installed = (name: string, version: string) => ({
		[`node_modules/${name}/package.json`]: JSON.stringify({ version }),
	});

	it.each([
		["another framework", { "package.json": packageJson({ vue: "3.0.0" }), "tsconfig.json": "{}" }],
		["the Pages Router", { ...without("app/layout.tsx"), "pages/index.tsx": "" }],
		[
			"the Pages Router and a src/app that Next ignores",
			{ ...without("app/layout.tsx"), "pages/a.tsx": "", "src/app/layout.tsx": "" },
		],
		["JavaScript", without("tsconfig.json")],
	])("is connected with %s, and sent to the guide", async (_name, files) => {
		fakeService();
		const { exitCode, output, file } = await init(await tempTree(files));
		expect(exitCode).toBe(0);
		expect(output).not.toContain("Create");
		expect(output).not.toContain("The example isn't added");
		expect(output).toContain(GUIDE);
		expect(await file(".env.local")).toContain(KEY);
		// Next reads that file; for another framework it isn't known.
		const isKnown = files["package.json"] === NEXT_APP["package.json"];
		expect(output.includes("Make sure that your server reads the DEVULTUR_SECRET in .env.local.")).toBe(!isKnown);
	});

	it.each([
		[
			"no layout for every page",
			{ ...without("app/layout.tsx"), "app/[locale]/layout.tsx": "" },
			"app has no root layout",
		],
		["its own lib/media.ts", { ...NEXT_APP, "lib/media.ts": "export {};" }, "lib/media.ts already exists"],
		["a lib/media folder", { ...NEXT_APP, "lib/media/index.ts": "export {};" }, "lib/media already exists"],
		["what some disks take for lib/media.ts", { ...NEXT_APP, "lib/Media.tsx": "" }, "lib/Media.tsx already exists"],
		["the page in JavaScript", { ...NEXT_APP, "app/devultur/page.jsx": "" }, "app/devultur/page.jsx already exists"],
		[
			"an old React",
			{ ...NEXT_APP, "package.json": packageJson({ next: "15.0.0", react: "^18.3.1" }) },
			"it needs React 19",
		],
		["an old React installed", { ...NEXT_APP, ...installed("react", "18.3.1") }, "it needs React 19"],
		[
			"a base path",
			{ ...NEXT_APP, "next.config.mjs": 'export default { basePath: "/shop" };' },
			"its URLs don't have the base path of next.config.mjs",
		],
		[
			"a base path of TanStack Start",
			{ ...START_APP, "vite.config.ts": 'tanstackStart({ router: { basepath: "/shop" } })' },
			"its URLs don't have the base path of vite.config.ts",
		],
		[
			"a base of Vite",
			{ ...START_APP, "vite.config.js": 'export default { base: "/shop/" };' },
			"its URLs don't have the base path of vite.config.js",
		],
		[
			"an old TanStack Start installed",
			{ ...START_APP, ...installed("@tanstack/react-start", "1.132.21") },
			"it needs TanStack Start 1.133",
		],
	])("keeps %s: nothing of the example is created", async (_name, files, reason) => {
		fakeService();
		const root = await tempTree(files);
		const { exitCode, output, hasFile } = await init(root);
		expect(exitCode).toBe(0);
		expect(output).toContain(`The example isn't added, because ${reason}`);
		expect(output).not.toContain("Create");
		expect(output).toContain(GUIDE);
		expect(hasFile("app/api")).toBe(false);
	});

	const START_PAGE = "src/routes/devultur.index.tsx";
	it.each([
		["a flat route", START_APP, "src/routes/api.media.upload.ts"],
		["half a flat route", START_APP, "src/routes/api/media.upload.ts"],
		["a route in a pathless layout", START_APP, "src/routes/_app/devultur.tsx"],
		["an index", START_APP, START_PAGE],
		["a page that would be inside of the example's", START_APP, "src/routes/devultur.settings.tsx"],
		["a page in a group", NEXT_APP, "app/(site)/devultur/page.tsx"],
		["a page in a slot", NEXT_APP, "app/@modal/devultur/page.tsx"],
		["a page that isn't code", NEXT_APP, "app/(site)/devultur/page.mdx"],
		["a route in a group", NEXT_APP, "app/(api)/api/media/upload/route.ts"],
		["a route with its optional parameters", NEXT_APP, "app/api/media/upload/[[...path]]/route.tsx"],
		["an API route of the Pages Router", NEXT_APP, "pages/api/media/upload.ts"],
		["an index of the Pages Router", NEXT_APP, "pages/devultur/index.jsx"],
		["a page with an extension of its own", NEXT_APP, "pages/devultur.page.tsx"],
		["optional parameters in the Pages Router", NEXT_APP, "pages/devultur/[[...path]].tsx"],
		["a layout file with its own URL", START_APP, "src/routes/devultur_.tsx"],
		["a page in every language", START_APP, "src/routes/{-$locale}/devultur.tsx"],
		["the lazy half of a route", START_APP, "src/routes/api.media.upload.lazy.tsx"],
		["a route file", START_APP, "src/routes/devultur.route.tsx"],
	])("keeps %s that has its URL: nothing of the example is created", async (_name, app, path) => {
		fakeService();
		const { exitCode, output, hasFile } = await init(await tempTree({ ...app, [path]: "" }));
		expect(exitCode).toBe(0);
		expect(output).toContain(`The example isn't added, because ${path} already answers one of its URLs.`);
		expect([hasFile("lib/media.ts"), hasFile("src/lib/media.ts")]).toEqual([false, false]);
	});

	it.each([
		[START_APP, "src/routes/devultur-news.tsx", "src/routes/devultur.tsx"],
		[START_APP, "src/routes/api.media.ts", "src/routes/devultur.tsx"],
		[START_APP, "src/routes/blog/devultur.tsx", "src/routes/devultur.tsx"],
		[NEXT_APP, "app/devultur/settings/page.tsx", "app/devultur/page.tsx"],
		[NEXT_APP, "app/devultur/loading.tsx", "app/devultur/page.tsx"],
		[NEXT_APP, "pages/devultur/[id].tsx", "app/devultur/page.tsx"],
		[NEXT_APP, "app/(site)/devultur/page.module.css", "app/devultur/page.tsx"],
		[NEXT_APP, "app/api/media/upload/[...path]/route.ts", "app/devultur/page.tsx"],
		[NEXT_APP, "app/not-devultur/page.tsx", "app/devultur/page.tsx"],
	])("gets it next to a route with another URL: %#", async (app, path, page) => {
		fakeService();
		expect((await init(await tempTree({ ...app, [path]: "" }))).hasFile(page)).toBe(true);
	});

	it("doesn't get a package that its React can't use", async () => {
		fakeService();
		const app = { ...NEXT_APP, "package.json": packageJson({ next: "15.0.0", react: "^18.3.1" }) };
		expect((await init(await tempTree(app))).commands).toEqual([{ command: "pnpm add @devultur/cloud" }]);
	});

	it.each([
		["src/app/layout.tsx", "src/app/devultur/page.tsx"],
		["app/layout.js", "app/devultur/page.tsx"],
	])("gets it next to %s", async (layout, page) => {
		fakeService();
		const { hasFile } = await init(await tempTree({ ...without("app/layout.tsx"), [layout]: "" }));
		expect(hasFile(page)).toBe(true);
	});

	it.each([
		[NEXT_APP, "next.config.ts", '// basePath: "/shop",\nexport default {};', "app/devultur/page.tsx"],
		[
			START_APP,
			"vite.config.ts",
			'/*\n base: "/shop/"\n*/\nexport default { server: { proxy: "https://base" } }; // base: "/"',
			"src/routes/devultur.tsx",
		],
		[START_APP, "vite.config.ts", 'export default { base: "/", plugins: [] };', "src/routes/devultur.tsx"],
		[
			START_APP,
			"vite.config.ts",
			'export default { resolve: { alias: { base: "./src/base" } } };',
			"src/routes/devultur.tsx",
		],
	])("gets it when nothing puts the app under another path: %#", async (app, config, code, page) => {
		fakeService();
		expect((await init(await tempTree({ ...app, [config]: code }))).hasFile(page)).toBe(true);
	});

	it("gets it with files that only look like its names", async () => {
		fakeService();
		const files = { ...NEXT_APP, "lib/media.test.ts": "", "lib/media-queries.ts": "" };
		expect((await init(await tempTree(files))).hasFile("lib/media.ts")).toBe(true);
	});
});
