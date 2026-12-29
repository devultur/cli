import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { parseSyncArgs, runSyncCommand } from "./commands/sync";
import { main } from "./main";
import { planSync } from "./sync/plan";
import { walkDirectory } from "./sync/walk";
import { captureIo, fakeDevultur, tempTree } from "./test-support";

const sha256 = (content: string) => createHash("sha256").update(content).digest("hex");

const SITE = {
	"index.html": "<h1>hi</h1>",
	"css/app.css": "body{}",
	"img/logo.svg": "<svg/>",
};

async function sync(args: string[], devultur = fakeDevultur()) {
	const { io, lines, errors } = captureIo();
	const exitCode = await runSyncCommand(args, io, devultur.client);
	return { exitCode, lines, errors, devultur };
}

describe("devultur sync", () => {
	it("uploads everything once, then nothing on an unchanged second run", async () => {
		const dir = await tempTree(SITE);
		const devultur = fakeDevultur();
		const first = await sync([dir, "--prefix", "site", "--public"], devultur);
		expect(first.exitCode).toBe(0);
		expect(devultur.uploads.map((upload) => upload.assetPath).sort()).toEqual([
			"site/css/app.css",
			"site/img/logo.svg",
			"site/index.html",
		]);
		expect(devultur.uploads[0]).toMatchObject({ visibility: "public" });
		expect(first.lines.at(-1)).toMatch(/^uploaded 3, unchanged 0, deleted 0, /);

		const second = await sync([dir, "--prefix", "site", "--public"], devultur);
		expect(second.exitCode).toBe(0);
		expect(devultur.uploads).toHaveLength(3);
		expect(second.lines.at(-1)).toBe("uploaded 0, unchanged 3, deleted 0, 0 B");
	});

	it("uploads only new and changed files, with the content type and the sha256", async () => {
		const dir = await tempTree(SITE);
		const devultur = fakeDevultur();
		devultur.seed("site/index.html", sha256(SITE["index.html"]), SITE["index.html"].length);
		devultur.seed("site/css/app.css", sha256("old"), 3);
		await sync([dir, "--prefix", "site/", "--public"], devultur);
		expect(devultur.uploads.map((upload) => upload.assetPath).sort()).toEqual([
			"site/css/app.css",
			"site/img/logo.svg",
		]);
		const css = devultur.uploads.find((upload) => upload.assetPath === "site/css/app.css");
		expect(css).toMatchObject({ contentType: "text/css; charset=utf-8", sha256: sha256("body{}") });
	});

	it("re-uploads unchanged bytes when --cache asks for a different header", async () => {
		const dir = await tempTree({ "app.1.js": "x" });
		const devultur = fakeDevultur();
		devultur.seed("site/app.1.js", sha256("x"), 1);
		await sync([dir, "--prefix", "site", "--public", "--cache", "immutable"], devultur);
		expect(devultur.uploads).toHaveLength(1);
		expect(devultur.uploads[0]?.cacheControl).toBe("public, max-age=31536000, immutable");
	});

	it("keeps remote files missing locally unless --delete, then prints the count", async () => {
		const dir = await tempTree(SITE);
		const devultur = fakeDevultur();
		devultur.seed("site/old.html", sha256("old"), 3);
		devultur.seed("other/keep.txt", sha256("k"), 1);

		const kept = await sync([dir, "--prefix", "site", "--public"], devultur);
		expect(devultur.deletes).toEqual([]);
		expect(kept.lines).toContain("1 remote file(s) not on disk were kept (pass --delete to remove them)");

		const deleted = await sync([dir, "--prefix", "site", "--public", "--delete"], devultur);
		expect(devultur.deletes).toEqual(["public/asset/site/old.html"]);
		expect(deleted.lines.at(-1)).toMatch(/deleted 1/);
		expect(devultur.remote.has("public/asset/other/keep.txt")).toBe(true);
	});

	it("changes nothing with --dry-run", async () => {
		const dir = await tempTree(SITE);
		const devultur = fakeDevultur();
		devultur.seed("site/old.html", sha256("old"), 3);
		const run = await sync([dir, "--prefix", "site", "--public", "--delete", "--dry-run"], devultur);
		expect(run.exitCode).toBe(0);
		expect(devultur.uploads).toEqual([]);
		expect(devultur.deletes).toEqual([]);
		expect(run.lines).toContain("  would delete site/old.html");
		expect(run.lines).toContain("would delete 1 remote file(s)");
		expect(run.lines.some((line) => line.startsWith("would upload 3, unchanged 0"))).toBe(true);
	});

	it("exits non-zero when an upload fails, after trying the rest", async () => {
		const dir = await tempTree(SITE);
		const devultur = fakeDevultur({ failingPaths: ["site/css/app.css"] });
		const run = await sync([dir, "--prefix", "site", "--public"], devultur);
		expect(run.exitCode).toBe(1);
		expect(devultur.uploads).toHaveLength(2);
		expect(run.errors).toEqual(["failed site/css/app.css: worker said no"]);
	});

	it("exits non-zero on a file name the asset namespace cannot hold", async () => {
		const dir = await tempTree({ "my file.txt": "x", "ok.txt": "y" });
		const run = await sync([dir, "--prefix", "site"]);
		expect(run.exitCode).toBe(1);
		expect(run.errors[0]).toMatch(/^failed my file.txt: unsupported path/);
	});

	it("needs an API key without an injected client", async () => {
		const dir = await tempTree(SITE);
		const { io, errors } = captureIo({});
		expect(await runSyncCommand([dir, "--prefix", "site"], io)).toBe(2);
		expect(errors).toEqual(["DEVULTUR_SECRET is not set"]);
	});

	it.each([
		[{ DEVULTUR_SECRET: "dvt_test_new" }, "dvt_test_new"],
		[{ DEVULTUR_API_KEY: "", DEVULTUR_SECRET: "dvt_test_new" }, "dvt_test_new"],
		[{ DEVULTUR_API_KEY: "dvt_test_old", DEVULTUR_SECRET: "dvt_test_app" }, "dvt_test_old"],
	])("reads the key of %o", async (env, key) => {
		const sent: (string | null)[] = [];
		vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
			sent.push(new Request(input, init).headers.get("authorization"));
			return new Response(null, { status: 401 });
		});
		const { io } = captureIo({ ...env, DEVULTUR_API_URL: "https://media.example.com" });
		await runSyncCommand([await tempTree(SITE), "--prefix", "site"], io);
		vi.unstubAllGlobals();
		expect(sent[0]).toBe(`Bearer ${key}`);
	});
});

describe("ignore rules", () => {
	it("skips dotfiles by default and whatever .devulturignore lists", async () => {
		const dir = await tempTree({
			...SITE,
			".env": "SECRET=1",
			".well-known/security.txt": "x",
			"drafts/a.html": "draft",
			"img/raw.psd": "psd",
			".devulturignore": "drafts/\n*.psd\n",
		});
		const paths = (await walkDirectory(dir)).map((file) => file.relativePath);
		expect(paths).toEqual(["css/app.css", "img/logo.svg", "index.html"]);

		const withDotfiles = (await walkDirectory(dir, { includeDotfiles: true })).map((file) => file.relativePath);
		expect(withDotfiles).toContain(".well-known/security.txt");
		expect(withDotfiles).not.toContain(".devulturignore");
	});
});

describe("planSync", () => {
	const file = (assetPath: string, content: string) => ({
		relativePath: assetPath,
		absolutePath: `/x/${assetPath}`,
		size: content.length,
		sha256: sha256(content),
		assetPath,
	});
	const entry = (path: string, content: string, cacheControl: string | null = null) => ({
		key: `public/asset/${path}`,
		path,
		size: content.length,
		etag: "e",
		sha256: sha256(content),
		sha256Verified: true,
		uploaded: "",
		cacheControl,
		visibility: "public" as const,
	});

	it("classifies new, changed, unchanged and orphaned files", () => {
		const plan = planSync(
			[file("s/a", "a"), file("s/b", "b2"), file("s/c", "c")],
			[entry("s/b", "b1"), entry("s/c", "c"), entry("s/gone", "g")],
		);
		expect(plan.uploads.map((upload) => [upload.file.assetPath, upload.reason])).toEqual([
			["s/a", "new"],
			["s/b", "changed"],
		]);
		expect(plan.unchanged.map((unchanged) => unchanged.assetPath)).toEqual(["s/c"]);
		expect(plan.orphans.map((orphan) => orphan.path)).toEqual(["s/gone"]);
	});

	it("treats a remote file without sha256 as changed", () => {
		const plan = planSync([file("s/a", "a")], [{ ...entry("s/a", "a"), sha256: null }]);
		expect(plan.uploads).toHaveLength(1);
	});
});

describe("arguments and dispatch", () => {
	it("validates the sync flags", () => {
		expect(parseSyncArgs(["dir"])).toMatchObject({ error: expect.stringMatching(/--prefix is required/) });
		expect(parseSyncArgs(["dir", "--prefix", "../x"])).toMatchObject({ error: expect.any(String) });
		expect(parseSyncArgs(["dir", "--prefix", "s", "--cache", "bogus"])).toMatchObject({
			error: "Invalid --cache value: bogus",
		});
		expect(parseSyncArgs(["dir", "--prefix", "s", "--concurrency", "0"])).toMatchObject({ error: expect.any(String) });
		expect(parseSyncArgs(["dir", "--prefix", "s", "--cache", "revalidate", "--public"])).toMatchObject({
			options: { prefix: "s/", visibility: "public", cacheControl: expect.stringContaining("max-age=86400") },
		});
	});

	it("prints the version and the help, and rejects unknown commands", async () => {
		const version = captureIo();
		expect(await main(["--version"], version.io, "1.2.3")).toBe(0);
		expect(version.lines).toEqual(["1.2.3"]);

		const help = captureIo();
		expect(await main(["--help"], help.io, "1.2.3")).toBe(0);
		expect(help.lines[0]).toContain("sync");

		const syncHelp = captureIo();
		expect(await main(["sync", "--help"], syncHelp.io, "1.2.3")).toBe(0);
		expect(syncHelp.lines[0]).toMatch(/^Usage: devultur sync/);

		const unknown = captureIo();
		expect(await main(["deploy"], unknown.io, "1.2.3")).toBe(2);
	});
});
