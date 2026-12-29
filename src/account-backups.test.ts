import { chmod, lstat, mkdir, readdir, readFile, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { withFileLock } from "./account/file-lock";
import { requestToMatch } from "./account/project-file";
import { replaceFile } from "./account/safe-write";
import { done, fakeAccount, needsApproval, terminal } from "./account-test-support";
import { applyCommand } from "./commands/apply";
import { backupsCommand } from "./commands/backups";
import { exportCommand } from "./commands/export";
import { keysCommand } from "./commands/keys";
import { settingsCommand } from "./commands/settings";
import { fakeTools } from "./init-test-support";
import { tempTree } from "./test-support";

const ENV = "# mine\nDATABASE_URL=postgres://x\nexport DEVULTUR_SECRET='dvt_test_abc' # key\nSTRIPE=whsec_stripe\n";
const SETTINGS = {
	security: { encrypt: true, sessionBinding: false, ipBinding: false },
	upload: { image: { maxSizeBytes: 5, accept: ["image/*"] } },
	captions: {},
	rawRetention: "30d",
};

afterEach(() => void vi.unstubAllGlobals());

type Terminal = Awaited<ReturnType<typeof terminal>>;
const backupsOf = async (at: Terminal) => (await at.run(backupsCommand, "list", "--json")).json().backups;

/** The same person's terminal, in another folder. */
async function inAnotherFolder(first: Terminal, files: Record<string, string> = {}) {
	const second = await terminal({ files, isSignedIn: false });
	second.env.XDG_CONFIG_HOME = first.env.XDG_CONFIG_HOME;
	return second;
}

it("copies the env files that aren't in git, only for the person, and needs no session", async () => {
	const at = await terminal({
		isSignedIn: false,
		files: { ".env.local": ENV, ".dev.vars": "A=1\n", ".env.example": "A=\n", "index.ts": "", ".envrc": "x" },
	});
	const { exitCode, all } = await at.run(backupsCommand, "create");
	expect(exitCode).toBe(0);
	expect(all).not.toContain("dvt_test_abc");
	const [backup] = await backupsOf(at);
	expect(backup).toMatchObject({ files: [".dev.vars", ".env.local"], reason: null });
	const place = join(at.env.XDG_CONFIG_HOME, "devultur/backups", backup.id);
	expect(await at.modeOf(place)).toBe(0o700);
	for (const file of await readdir(place)) expect(await at.modeOf(join(place, file))).toBe(0o600);
	expect((await (await terminal()).run(backupsCommand, "create")).error).toContain("no env files");
});

it("puts them back, and keeps what was there", async () => {
	const at = await terminal({ files: { ".env.local": ENV } });
	await at.run(backupsCommand, "create");
	const [{ id }] = await backupsOf(at);
	expect((await at.run(backupsCommand, "restore", id, "--yes")).output).toContain("already like that");
	await writeFile(join(at.root, ".env.local"), "NEW=1\n");
	expect((await at.run(backupsCommand, "restore", id, "--dry-run")).output).toContain("will be replaced");
	expect(await at.file(".env.local")).toBe("NEW=1\n");
	const { previous } = (await at.run(backupsCommand, "restore", id, "--yes", "--json")).json();
	expect(await at.file(".env.local")).toBe(ENV);
	await at.run(backupsCommand, "restore", previous, "--yes");
	expect(await at.file(".env.local")).toBe("NEW=1\n");
});

it("doesn't give one app's Devultur keys to another, unless it's asked", async () => {
	const first = await terminal({ files: { ".env.local": `${ENV}DEVULTUR_WEBHOOK_SECRET=whsec_mine\n` } });
	await first.run(backupsCommand, "create");
	const [{ id }] = await backupsOf(first);
	const second = await inAnotherFolder(first);
	expect((await second.run(backupsCommand, "restore", id, "--yes")).output).toContain("Without its Devultur keys");
	const text = await second.file(".env.local");
	expect(text).toBe(
		"# mine\nDATABASE_URL=postgres://x\nexport DEVULTUR_SECRET='' # key\nSTRIPE=whsec_stripe\nDEVULTUR_WEBHOOK_SECRET=\n",
	);
	expect(await second.file(".gitignore")).toContain(".env.local");
	const third = await inAnotherFolder(first);
	await third.run(backupsCommand, "restore", id, "--yes", "--with-keys");
	expect(await third.file(".env.local")).toContain("dvt_test_abc");
});

it("only restores what's in the list, and nothing that a manifest invents", async () => {
	const at = await terminal();
	for (const id of ["../../x", "20261229-000000-abcdef"]) {
		expect((await at.run(backupsCommand, "restore", id, "--yes", "--json")).json().code).toBe("backup_not_found");
	}
	const id = "20261229-000000-abcdef";
	const place = join(at.env.XDG_CONFIG_HOME, "devultur/backups", id);
	await mkdir(place, { recursive: true });
	await writeFile(join(place, "backup.json"), JSON.stringify({ createdAt: 1, folder: "/x", files: ["../evil"] }));
	expect(await backupsOf(at)).toEqual([]);
});

it("keeps a copy of a new key, and only the last ones it makes by itself", async () => {
	const at = await terminal();
	const names = Array.from({ length: 22 }, (_, index) => `KEY_${index}`);
	const created = { name: "a", prefix: "dvt_test_r", environment: "test", scopes: [] };
	fakeAccount({ "keys.create": done({ ...created, key: "dvt_test_raw" }) });
	await writeFile(join(at.root, ".env.local"), "A=1\n");
	await at.run(backupsCommand, "create");
	for (const name of names) await at.run(keysCommand, "create", "a", "--project", "shop", "--yes", "--var", name);
	const backups = await backupsOf(at);
	expect(backups).toHaveLength(21);
	expect(backups.filter(({ reason }: { reason: string | null }) => reason === null)).toHaveLength(1);
	expect(backups[0].reason).toBe("after saving KEY_21");
});

it("exports the settings without asking where, once the file names the project", async () => {
	const { operations } = fakeAccount({ "settings.get": done({ settings: SETTINGS }) });
	const at = await terminal();
	expect((await at.run(exportCommand, "--yes")).exitCode).toBe(2);
	expect((await at.run(exportCommand, "--project", "shop", "--dry-run")).output).toContain("Create devultur.json");
	await expect(at.file("devultur.json")).rejects.toThrow();
	expect((await at.run(exportCommand, "--project", "shop", "--yes")).exitCode).toBe(0);
	expect(JSON.parse(await at.file("devultur.json"))).toEqual({ project: "shop", settings: SETTINGS });
	expect((await at.run(exportCommand)).output).toContain("already up to date");
	expect(operations().at(-1)).toEqual({ operation: "settings.get", input: { project: "shop" } });
	await at.run(settingsCommand, "get");
	expect(operations().at(-1)).toEqual({ operation: "settings.get", input: { project: "shop" } });
});

it("applies them to another project, removing what the file doesn't have, and can go back", async () => {
	const current = { ...SETTINGS, upload: { image: { visibility: "public" }, video: { maxSizeBytes: 9 } } };
	const { operations } = fakeAccount({
		"settings.get": done({ settings: current }),
		"settings.update": done({ settings: SETTINGS }),
	});
	const at = await terminal({ files: { "devultur.json": JSON.stringify({ project: "shop", settings: SETTINGS }) } });
	const applied = await at.run(applyCommand, "--project", "other", "--yes", "--json");
	expect(applied.error).toContain('upload.image.visibility: "public" → nothing');
	const upload = {
		image: { visibility: null, maxSizeBytes: 5, accept: ["image/*"] },
		video: { maxSizeBytes: null },
	};
	expect(operations().at(-1)).toEqual({
		operation: "settings.update",
		input: { ...SETTINGS, upload, project: "other" },
	});
	const { backup } = applied.json();
	const back = await at.run(applyCommand, "--backup", backup, "--json", "--yes");
	expect(back.json()).toMatchObject({ changed: false });
	expect(operations().at(-1)?.input).toMatchObject({ project: "other" });
});

it("refuses a file that isn't right", async () => {
	const { operations } = fakeAccount();
	for (const text of ["{", "[]", '{"project":1}', '{"settings":[]}', '{"project":"shop"}']) {
		const at = await terminal({ files: { "devultur.json": text } });
		expect((await at.run(applyCommand, "--yes")).exitCode).toBe(2);
	}
	expect((await (await terminal()).run(applyCommand, "--yes")).error).toContain("devultur export writes it");
	expect(operations()).toEqual([]);
});

it("names the rules to remove, and leaves alone a part that isn't in the file", () => {
	const current = {
		upload: { image: { optimize: { format: "webp", maxSidePx: 100 } }, file: { accept: ["a/b"] } },
		captions: { locales: ["es"] },
	};
	expect(requestToMatch(current, {})).toEqual({});
	expect(requestToMatch(current, { captions: {}, upload: {} })).toEqual({
		captions: { locales: null },
		upload: { image: { optimize: null }, file: { accept: null } },
	});
	expect(requestToMatch(current, { upload: { image: { optimize: { format: "avif" } } } })).toEqual({
		upload: { image: { optimize: { format: "avif", maxSidePx: null } }, file: { accept: null } },
	});
});

it("leaves every Devultur secret behind, wherever it is, and what the other app already has", async () => {
	const env = [
		"# DEVULTUR_SECRET=dvt_live_old",
		'CONFIG={"key":"dvt_live_inside"}',
		"DEVULTUR_SECRET=dvt_test_mine",
		"NAME=x # dvt_live_comment",
		"# HOOK = what checks that an event comes from Devultur, only for your server",
		"HOOK=whsec_a+b/c=",
		"STRIPE=whsec_stripe",
	].join("\n");
	const first = await terminal({ files: { ".env.local": env } });
	await first.run(backupsCommand, "create");
	const [{ id }] = await backupsOf(first);
	const second = await inAnotherFolder(first, { ".env.local": "DEVULTUR_SECRET=dvt_test_own\n" });
	expect((await second.run(backupsCommand, "restore", id, "--yes")).output).toContain("DEVULTUR_SECRET stays as it is");
	const text = await second.file(".env.local");
	expect(text.match(/(?:dvt|whsec)_[\w+/=]+/g)).toEqual(["dvt_test_own", "whsec_stripe"]);
	expect(text).toContain("HOOK=\n");
});

it("never loses the backup it's restoring, nor the file it couldn't write", async () => {
	const at = await terminal({ files: { ".env.local": "KEY=first\n" } });
	fakeAccount({ "keys.create": done({ key: "dvt_test_raw", name: "a" }) });
	const create = (name: string) => at.run(keysCommand, "create", "a", "--project", "s", "--yes", "--var", name);
	for (let index = 0; index < 20; index++) await create(`K${index}`);
	const oldest = (await backupsOf(at)).at(-1).id;
	await chmod(join(at.root, ".env.local"), 0o400);
	expect((await at.run(backupsCommand, "restore", oldest, "--yes")).exitCode).toBe(1);
	expect(await backupsOf(at)).toHaveLength(20);
	await chmod(join(at.root, ".env.local"), 0o644);
	expect((await at.run(backupsCommand, "restore", oldest, "--yes")).exitCode).toBe(0);
	expect(await at.modeOf(join(at.root, ".env.local"))).toBe(0o600);
	expect((await backupsOf(at)).map(({ id }: { id: string }) => id)).toContain(oldest);
});

it("copies the file where a key was saved, whatever its name", async () => {
	fakeAccount({ "keys.create": done({ key: "dvt_test_raw", name: "a" }) });
	const at = await terminal({ files: { "apps/web/x": "", ".env": "A=1\n" } });
	await symlink("/nobody/has/this", join(at.root, ".env.staging"));
	for (const file of ["apps/web/.env.local", "secrets.env"]) {
		const { json } = await at.run(keysCommand, "create", "a", "--project", "s", "--yes", "--file", file, "--json");
		expect(json().warnings).toBeUndefined();
		const [{ id, files }] = await backupsOf(at);
		expect(files).toEqual([".env", file]);
		await rm(join(at.root, file));
		await at.run(backupsCommand, "restore", id, "--yes");
		expect(await at.file(file)).toContain("dvt_test_raw");
	}
	await symlink(await tempTree({}), join(at.root, "link"));
	const outside = ["create", "a", "--project", "s", "--yes", "--file", "link/.env"];
	expect((await at.run(keysCommand, ...outside)).exitCode).toBe(2);
});

it("doesn't fill the list with changes that are still waiting", async () => {
	fakeAccount({
		"settings.get": done({ settings: SETTINGS }),
		"settings.update": needsApproval,
		approval: [{ status: "waiting" }, { status: "denied" }],
	});
	const at = await terminal();
	const args = ["set", '{"captions":{"locales":["es"]}}', "--project", "s", "--yes", "--no-wait"];
	expect((await at.run(settingsCommand, ...args)).exitCode).toBe(3);
	expect((await at.run(settingsCommand, ...args, "--approval", "a")).exitCode).toBe(3);
	expect((await at.run(settingsCommand, ...args, "--approval", "a")).exitCode).toBe(1);
	expect(await backupsOf(at)).toEqual([]);
});

it("keeps backups out of git, and the settings of a file it replaces", async () => {
	fakeAccount({ "settings.get": done({ settings: SETTINGS }) });
	const mine = { project: "s", settings: { captions: { locales: ["fr"] } } };
	const at = await terminal({ files: { "devultur.json": JSON.stringify(mine) } });
	await at.run(exportCommand, "--yes");
	const [backup] = await backupsOf(at);
	expect(backup).toMatchObject({ project: "s", files: [], reason: "before replacing devultur.json" });
	expect(await readFile(join(at.env.XDG_CONFIG_HOME, "devultur/.gitignore"), "utf8")).toBe("*\n");
	expect((await at.run(backupsCommand, "restore", backup.id, "--yes")).error).toContain("apply --backup");
});

it("keeps the backup whose settings are waiting for approval", async () => {
	fakeAccount({ "settings.get": done({ settings: SETTINGS }), "settings.update": done({ settings: SETTINGS }) });
	const at = await terminal();
	const set = (days: string) => at.run(settingsCommand, "set", `{"rawRetention":"${days}"}`, "--project", "s", "--yes");
	for (let index = 0; index < 20; index++) await set("60d");
	const oldest = (await backupsOf(at)).at(-1).id;
	const current = { ...SETTINGS, rawRetention: "1y" };
	const apply = (...args: string[]) => at.run(applyCommand, "--backup", oldest, "--yes", ...args);
	fakeAccount({ "settings.get": done({ settings: current }), "settings.update": needsApproval, approval: done({}) });
	expect((await apply("--no-wait")).exitCode).toBe(3);
	expect((await apply("--approval", "a")).exitCode).toBe(0);
	const ids = (await backupsOf(at)).map(({ id }: { id: string }) => id);
	expect(ids).toContain(oldest);
	expect(ids).toHaveLength(21);
});

it("copies what a link in git leads to, and doesn't replace what it couldn't copy", async () => {
	const asked: string[] = [];
	const tools = fakeTools();
	const { run } = tools.tools;
	let trackedName = "link.env";
	tools.tools.run = async (command, options) => {
		asked.push(command.at(-1) ?? "");
		const isTracked = command[1] === "ls-files" && command.at(-1) === trackedName;
		return isTracked ? { exitCode: 0, stdout: "", output: "" } : run(command, options);
	};
	const at = await terminal({ tools, files: { "shared.env": "A=1\n" } });
	await symlink("shared.env", join(at.root, ".env"));
	await at.run(backupsCommand, "create");
	const [{ id, files }] = await backupsOf(at);
	expect(files).toEqual([".env"]);
	await writeFile(join(at.root, "shared.env"), "A=2\n");
	const { previous } = (await at.run(backupsCommand, "restore", id, "--yes", "--json")).json();
	expect(previous).not.toBeNull();
	expect(await at.file("shared.env")).toBe("A=1\n");
	expect((await lstat(join(at.root, ".env"))).isSymbolicLink()).toBe(true);
	trackedName = "shared.env";
	await writeFile(join(at.root, "shared.env"), "A=3\n");
	expect((await at.run(backupsCommand, "restore", id, "--yes")).exitCode).toBe(1);
	expect(await at.file("shared.env")).toBe("A=3\n");
});

it("doesn't drop or hide a key that the other app has", async () => {
	const first = await terminal({
		files: { ".env.local": "A=1\nDEVULTUR_SECRET=dvt_test_first\n", ".env.staging": "B=1\n" },
	});
	await first.run(backupsCommand, "create");
	const [{ id }] = await backupsOf(first);
	const second = await inAnotherFolder(first, {
		".env": "DEVULTUR_SECRET=dvt_test_own\n",
		".env.staging": "OLD=1\nDEVULTUR_CI=dvt_test_ci\n",
	});
	expect((await second.run(backupsCommand, "restore", id, "--yes")).exitCode).toBe(0);
	expect(await second.file(".env.local")).toBe("A=1\n");
	expect(await second.file(".env.staging")).toContain("DEVULTUR_CI=dvt_test_ci\n");
	expect(await second.file(".env.staging")).not.toContain("OLD");
});

it("leaves nothing next to the file it writes, and waits for one that was left locked", async () => {
	const at = await terminal();
	const path = join(at.root, "x.env");
	await replaceFile(path, "A=1\n");
	expect((await readdir(at.root)).sort()).toEqual([".gitignore", "x.env"]);
	const lock = async () =>
		(await readdir(join(at.env.XDG_CONFIG_HOME, "devultur"))).find((name) => name.startsWith(".lock-"));
	let name: string | undefined;
	await withFileLock(at.env, path, async () => {
		name = await lock();
	});
	expect(await lock()).toBeUndefined();
	const left = join(at.env.XDG_CONFIG_HOME, "devultur", name ?? "");
	await mkdir(left);
	await utimes(left, 1, 1);
	expect(await withFileLock(at.env, path, async () => "done")).toBe("done");
});
