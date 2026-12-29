import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { APPROVAL, done, fakeAccount, needsApproval, refused, terminal } from "./account-test-support";
import { domainsCommand } from "./commands/domains";
import { keysCommand } from "./commands/keys";
import { orgsCommand } from "./commands/orgs";
import { projectsCommand } from "./commands/projects";
import { settingsCommand } from "./commands/settings";
import { webhooksCommand } from "./commands/webhooks";
import { fakeTools } from "./init-test-support";

const KEY = "dvt_test_the-raw-key";
const CREATED = done({ key: KEY, name: "server", prefix: "dvt_test_the", environment: "test", scopes: ["media:read"] });
const LIVE = done({ key: "dvt_live_raw", name: "server", prefix: "dvt_live_r", environment: "live", scopes: [] });
const newKey = ["create", "server", "--project", "shop", "--yes"];

afterEach(() => void vi.unstubAllGlobals());

it("lists projects, without letting a name move the cursor", async () => {
	const projects = [{ slug: "shop", name: "Shop\u001B[2K\u202Eevil", organization: "ana" }];
	fakeAccount({ "projects.list": done({ projects }) });
	const { run } = await terminal();
	expect((await run(projectsCommand, "list")).output).toBe("shop  Shop[2Kevil  (ana)");
	expect((await run(projectsCommand, "list", "--json")).json()).toEqual({ projects });
});

it("lists the organizations, to know where to create one", async () => {
	fakeAccount({ "organizations.list": done({ organizations: [{ slug: "team", name: "Team", role: "admin" }] }) });
	expect((await (await terminal()).run(orgsCommand, "list")).output).toBe("team  Team  (admin)");
});

it("creates a project only once somebody chose how its files are stored", async () => {
	const project = { slug: "shop", name: "Shop" };
	const { operations } = fakeAccount({ "projects.create": done({ project }) });
	const { run } = await terminal();
	expect((await run(projectsCommand, "create", "Shop", "--yes")).exitCode).toBe(2);
	expect((await run(projectsCommand, "create", "Shop", "--yes", "--encrypt", "--no-encrypt")).exitCode).toBe(2);
	expect(operations()).toEqual([]);
	expect((await run(projectsCommand, "create", "Shop", "--encrypt", "--org", "team", "-y")).exitCode).toBe(0);
	expect(operations()).toEqual([
		{ operation: "projects.create", input: { name: "Shop", encrypt: true, organization: "team" } },
	]);
});

it("asks before a change, and does nothing without a yes", async () => {
	const { operations } = fakeAccount();
	const no = await terminal({ tools: fakeTools({ answer: false }) });
	expect(await no.run(projectsCommand, "delete", "shop")).toMatchObject({ exitCode: 1, error: "Nothing was changed." });
	expect(no.questions).toHaveLength(1);
	const nobody = await terminal({ tools: fakeTools({ isInteractive: false }) });
	const { exitCode, error } = await nobody.run(projectsCommand, "delete", "shop");
	expect(exitCode).toBe(2);
	expect(error).toContain("--yes");
	const dryRun = await no.run(projectsCommand, "delete", "shop", "--dry-run", "--json");
	expect(dryRun.exitCode).toBe(0);
	expect(dryRun.json()).toEqual({ status: "dry_run", plan: [expect.stringContaining("Delete the project shop")] });
	expect(operations()).toEqual([]);
});

it("saves a new key in the app's file, out of git, and never prints it", async () => {
	const { operations } = fakeAccount({ "keys.create": CREATED });
	for (const format of [[], ["--json"]]) {
		const { run, file, modeOf, root } = await terminal({ files: { "package.json": "{}" } });
		const { exitCode, all } = await run(keysCommand, ...newKey, "--scopes", "media:read, media:write", ...format);
		expect(exitCode).toBe(0);
		expect(all).not.toContain(KEY);
		expect(all).toContain(".env.local");
		expect(await file(".env.local")).toContain(`DEVULTUR_SECRET=${KEY}\n`);
		expect(await modeOf(`${root}/.env.local`)).toBe(0o600);
		expect(await file(".gitignore")).toContain(".env.local");
	}
	const input = { project: "shop", name: "server", environment: "test", scopes: ["media:read", "media:write"] };
	expect(operations()[0]).toEqual({ operation: "keys.create", input });
});

it("doesn't ask for a key it couldn't save", async () => {
	const { operations } = fakeAccount({ "keys.create": CREATED });
	const taken = await terminal({ files: { ".env.local": "DEVULTUR_SECRET=other\n" } });
	const { exitCode, error } = await taken.run(keysCommand, ...newKey);
	expect(exitCode).toBe(1);
	expect(error).toContain("already has a DEVULTUR_SECRET");
	expect(await taken.file(".env.local")).toBe("DEVULTUR_SECRET=other\n");
	const tracked = await terminal({ tools: fakeTools({ isTracked: true }) });
	expect((await tracked.run(keysCommand, ...newKey)).error).toContain("already in git");
	const { run } = await terminal();
	expect((await run(keysCommand, ...newKey, "--file", "../.env")).exitCode).toBe(2);
	expect((await run(keysCommand, ...newKey, "--var", "A B")).exitCode).toBe(2);
	expect(operations()).toEqual([]);
});

it("adds a second key next to the first, in its own variable", async () => {
	fakeAccount({ "keys.create": CREATED });
	const { run, file } = await terminal({ files: { ".env.local": "DEVULTUR_SECRET=other\n" } });
	expect((await run(keysCommand, ...newKey, "--var", "DEVULTUR_CI")).exitCode).toBe(0);
	const text = await file(".env.local");
	expect(text).toContain("DEVULTUR_SECRET=other\n");
	expect(text).toContain(`DEVULTUR_CI=${KEY}\n`);
});

it("shows the link of a sensitive change, waits through an outage and finishes it", async () => {
	const { operations } = fakeAccount({
		"keys.create": needsApproval,
		approval: [{ status: "waiting" }, new Error("offline"), refused(503, "down"), refused(429, "rate_limited"), LIVE],
	});
	const { run, file, openedUrls } = await terminal();
	const { exitCode, all } = await run(keysCommand, ...newKey, "--live");
	expect(exitCode).toBe(0);
	expect(all).toContain(APPROVAL.url);
	expect(all).not.toContain("dvt_live_raw");
	expect(openedUrls).toEqual([APPROVAL.url]);
	expect(operations().slice(1)).toEqual(Array(5).fill({ ...operations()[0], approval: APPROVAL.id }));
	expect(await file(".env.production.local")).toContain("DEVULTUR_SECRET=dvt_live_raw");
});

it("says why it wasn't done", async () => {
	for (const [status, code] of [
		["denied", "approval_denied"],
		["expired", "approval_expired"],
		["outdated", "approval_outdated"],
	]) {
		fakeAccount({ "projects.delete": needsApproval, approval: { status } });
		const { run } = await terminal();
		const { exitCode, json } = await run(projectsCommand, "delete", "shop", "--yes", "--json");
		expect([exitCode, json().code]).toEqual([1, code]);
	}
});

it("can stop at the link, and go on later with the same command", async () => {
	const { operations } = fakeAccount({ "keys.create": needsApproval, approval: [{ status: "waiting" }, LIVE] });
	const { run, file, openedUrls } = await terminal();
	const asked = await run(keysCommand, ...newKey, "--live", "--no-wait", "--json");
	expect(asked.exitCode).toBe(3);
	expect(asked.json()).toEqual({ status: "approval_required", approval: APPROVAL });
	expect(openedUrls).toEqual([]);
	const resume = ["create", "server", "--project", "shop", "--live", "--approval", APPROVAL.id, "--no-wait"];
	expect((await run(keysCommand, ...resume)).exitCode).toBe(3);
	expect((await run(keysCommand, ...resume)).exitCode).toBe(0);
	expect(await file(".env.production.local")).toContain("dvt_live_raw");
	expect(operations().filter(({ approval }) => !approval)).toHaveLength(1);
});

it("never prints a secret, whatever an approval was for", async () => {
	fakeAccount({ approval: LIVE, "webhooks.get": done({ webhook: null }) });
	const { run } = await terminal();
	const resume = ["--project", "shop", "--approval", "x"];
	for (const [command, args] of [
		[projectsCommand, ["delete", "shop", "--approval", "x"]],
		[keysCommand, ["revoke", "a", ...resume]],
		[webhooksCommand, ["remove", ...resume]],
		[webhooksCommand, ["set", "https://a.example", ...resume]],
	] as const) {
		expect((await run(command, ...args, "--json")).all).not.toContain("dvt_live_raw");
	}
});

it("doesn't say that a change failed when it only lost the answer", async () => {
	fakeAccount({ "keys.create": needsApproval, approval: [new Error("offline"), { status: "expired" }] });
	const { run } = await terminal();
	const { exitCode, json } = await run(keysCommand, ...newKey, "--live", "--json");
	expect([exitCode, json().code]).toEqual([1, "unknown_result"]);
	fakeAccount({ "projects.delete": new Error("offline") });
	expect((await run(projectsCommand, "delete", "shop", "--yes")).error).toContain("may be done already");
});

it("refuses an empty option, instead of making a wider key", async () => {
	const { operations } = fakeAccount();
	const { run } = await terminal();
	for (const option of ["--scopes=", "--path-prefix="]) {
		expect((await run(keysCommand, ...newKey, option)).exitCode).toBe(2);
	}
	expect(operations()).toEqual([]);
});

it("warns when git can't tell, and when another file has the variable", async () => {
	fakeAccount({ "keys.create": CREATED });
	const files = { ".git/HEAD": "", "package.json": "{}", ".env": "DEVULTUR_SECRET=old\n" };
	const { run } = await terminal({ files, tools: fakeTools({ doesGitAnswer: false }) });
	const { json, error } = await run(keysCommand, ...newKey, "--json");
	expect(json().warnings).toEqual([
		expect.stringContaining("Git couldn't say"),
		"Your app will use it instead of the DEVULTUR_SECRET in .env.",
	]);
	expect(error).toContain("Git couldn't say");
});

it("puts a webhook's secret where another file doesn't hide it", async () => {
	const webhook = { url: "https://a.example/", fileEvents: false, downloadEvents: false };
	fakeAccount({ "webhooks.get": done({ webhook: null }), "webhooks.set": done({ webhook, secret: "whsec_raw" }) });
	const files = { "package.json": "{}", ".env.development": "DEVULTUR_WEBHOOK_SECRET=old\n" };
	const { run, file } = await terminal({ files });
	await run(webhooksCommand, "set", "https://a.example", "--project", "shop", "--yes");
	expect(await file(".env.development.local")).toContain("whsec_raw");
});

it("doesn't promise in a dry run what it would refuse", async () => {
	const webhook = { url: "https://a.example/", fileEvents: false, downloadEvents: false };
	fakeAccount({ "webhooks.get": done({ webhook }) });
	const { run } = await terminal({ files: { ".env.local": "DEVULTUR_SECRET=x\n" } });
	const set = (url: string) => run(webhooksCommand, "set", url, "--project", "shop", "--dry-run", "--json");
	expect((await set("https://a.example")).exitCode).toBe(0);
	expect((await set("https://b.example")).json().code).toBe("webhook_exists");
	expect((await run(keysCommand, "create", "a", "--project", "shop", "--dry-run")).exitCode).toBe(1);
});

it("keeps every key when several commands save at the same time", async () => {
	fakeAccount({ "keys.create": CREATED });
	const { run, file } = await terminal({ files: { ".env.local": "MINE=1\n" } });
	const names = ["A", "B", "C", "D", "E", "F", "G", "H"];
	const results = await Promise.all(names.map((name) => run(keysCommand, ...newKey, "--var", name)));
	const text = await file(".env.local");
	expect(text).toContain("MINE=1\n");
	names.forEach((name, index) => {
		expect(results[index]?.exitCode).toBe(0);
		expect(text).toContain(`${name}=${KEY}\n`);
	});
});

it("doesn't take Enter as a yes to lose original videos", async () => {
	const { operations } = fakeAccount({
		"settings.get": done({ settings: { rawRetention: "1y" } }),
		"settings.update": done({ settings: {} }),
	});
	const tools = fakeTools({ answer: false });
	const { run, risks } = await terminal({ tools });
	const { output } = await run(settingsCommand, "set", '{"rawRetention":"off"}', "--project", "shop");
	expect(output).toContain("are deleted");
	expect(risks).toEqual([true]);
	await run(settingsCommand, "set", '{"rawRetention":"forever"}', "--project", "shop");
	expect(risks).toEqual([true, false]);
	expect(operations().every(({ operation }) => operation === "settings.get")).toBe(true);
});

it("reads the settings it printed, also as Windows PowerShell saves them", async () => {
	const settings = { upload: { image: { maxSizeBytes: 9 } } };
	const { operations } = fakeAccount({ "settings.get": done({ settings: {} }), "settings.update": done({ settings }) });
	const { run, root } = await terminal();
	const text = `\uFEFF${JSON.stringify({ settings })}`;
	for (const encoding of ["utf8", "utf16le"] as const) {
		await writeFile(join(root, "s.json"), text, encoding);
		const args = ["set", "--file", "s.json", "--project", "shop", "--yes"];
		expect((await run(settingsCommand, ...args)).exitCode).toBe(0);
		expect(operations().at(-1)?.input).toEqual({ ...settings, project: "shop" });
	}
});

it("answers in JSON also when the action is wrong", async () => {
	const { run } = await terminal();
	for (const args of [["--json"], ["lst", "--json"]]) {
		const { exitCode, json } = await run(projectsCommand, ...args);
		expect([exitCode, json().code]).toEqual([2, "usage"]);
	}
});

it("doesn't save anything with the approval of something else", async () => {
	fakeAccount({ approval: done({ deleted: "shop" }) });
	const { run, file } = await terminal();
	expect((await run(keysCommand, ...newKey, "--approval", "other")).exitCode).toBe(1);
	await expect(file(".env.local")).rejects.toThrow();
});

it("saves the secret of a new webhook, and changes one that's there without touching the file", async () => {
	const url = "https://shop.example/hook";
	const webhook = { url, fileEvents: true, downloadEvents: false };
	const args = ["set", url, "--project", "shop", "--file-events", "on", "--yes"];
	const input = { project: "shop", environment: "test", url, fileEvents: true };
	const { operations } = fakeAccount({
		"webhooks.get": [done({ webhook: null }), done({ webhook })],
		"webhooks.set": [done({ webhook, secret: "whsec_raw" }), done({ webhook })],
	});
	const { run, file } = await terminal();
	const first = await run(webhooksCommand, ...args, "--json");
	expect(first.json()).toEqual({ webhook, savedIn: { file: ".env.local", variable: "DEVULTUR_WEBHOOK_SECRET" } });
	expect(first.all).not.toContain("whsec_raw");
	expect(await file(".env.local")).toContain("DEVULTUR_WEBHOOK_SECRET=whsec_raw\n");
	expect((await run(webhooksCommand, ...args)).exitCode).toBe(0);
	expect(operations()[1]).toEqual({ operation: "webhooks.set", input });
	expect((await run(webhooksCommand, "set", url, "--project", "shop", "--file-events", "maybe")).exitCode).toBe(2);
});

it("shows what changes in the settings, and doesn't ask for what's already so", async () => {
	const settings = { security: { encrypt: true }, upload: { image: { accept: ["image/*"], maxSizeBytes: 5 } } };
	const { operations } = fakeAccount({ "settings.get": done({ settings }), "settings.update": done({ settings }) });
	const { run } = await terminal({ files: { "rules.json": '{"upload":{"image":{"maxSizeBytes":9,"accept":null}}}' } });
	const set = (...args: string[]) => run(settingsCommand, "set", "--project", "shop", "--yes", ...args);
	const changed = await set("--file", "rules.json");
	expect(changed.output).toContain("upload.image.maxSizeBytes: 5 → 9");
	expect(changed.output).toContain('upload.image.accept: ["image/*"] → nothing');
	const input = { project: "shop", upload: { image: { maxSizeBytes: 9, accept: null } } };
	expect(operations()[1]).toEqual({ operation: "settings.update", input });
	expect((await set('{"security":{"encrypt":true}}', "--json")).json()).toMatchObject({ changed: false });
	// Sent all the same: only the service knows if a name is misspelled.
	expect(operations().at(-1)?.operation).toBe("settings.update");
	const updateCount = operations().length;
	await set('{"security":{"encrypt":true}}', "--dry-run");
	expect(operations()).toHaveLength(updateCount + 1);
	for (const wrong of [[], ["{"], ["[]"], ['{"project":"other"}'], ["{}", "--file", "rules.json"]]) {
		expect((await set(...wrong)).exitCode).toBe(2);
	}
});

it("connects a domain, waits for its records and says when it couldn't", async () => {
	const domain = {
		hostname: "m.shop.com",
		status: "pending",
		isPrimary: false,
		isBeingAdded: true,
		records: [{ type: "CNAME", name: "m.shop.com", value: "cname.example.com", check: null }],
		failure: null,
		checkFinishedAt: null as number | null,
	};
	const ready = { ...domain, isBeingAdded: false, records: [{ ...domain.records[0], check: "wrong_target" }] };
	const add = ["add", "m.shop.com", "--project", "shop", "--yes"];
	const added = done({ domain });
	fakeAccount({ "domains.add": added, "domains.list": [done({ domains: [domain] }), done({ domains: [ready] })] });
	const at = await terminal();
	const { exitCode, output } = await at.run(domainsCommand, ...add);
	expect(exitCode).toBe(0);
	expect(output).toContain("CNAME  m.shop.com  →  cname.example.com  (wrong target)");
	fakeAccount({ "domains.add": added, "domains.list": done({ domains: [] }) });
	expect((await at.run(domainsCommand, ...add, "--json")).json().code).toBe("cloudflare_error");
	const checked = { ...ready, status: "active", checkFinishedAt: 2 };
	const outage = refused(502, "key_service_unavailable");
	const list = [outage, done({ domains: [checked] })];
	fakeAccount({ "domains.check": done({ domain: ready, isChecking: true }), "domains.list": list });
	const args = ["check", "m.shop.com", "--project", "shop"];
	expect((await at.run(domainsCommand, ...args)).output).toBe("m.shop.com  active");
	fakeAccount({
		"domains.check": done({ domain: ready, isChecking: true }),
		"domains.list": done({ domains: [ready] }),
	});
	expect((await at.run(domainsCommand, ...args, "--json")).json().code).toBe("check_failed");
	fakeAccount({ "domains.check": done({ domain: ready, isChecking: false }) });
	expect((await at.run(domainsCommand, ...args, "--json")).json()).toMatchObject({ checked: false });
	fakeAccount({ "domains.add": added, "domains.list": done({ domains: [domain] }) });
	expect((await at.run(domainsCommand, ...add)).output).toContain("still being connected");
});

it("explains a refusal of the service, and a command that's wrong", async () => {
	fakeAccount({ "keys.revoke": refused(404, "key_not_found", "This project has no key called x") });
	const { run } = await terminal();
	const args = ["revoke", "x", "--project", "shop", "--yes"];
	expect(await run(keysCommand, ...args)).toMatchObject({ exitCode: 1, error: "This project has no key called x" });
	expect((await run(keysCommand, ...args, "--json")).json()).toEqual({
		error: "This project has no key called x",
		code: "key_not_found",
	});
	for (const wrong of [
		[],
		["toString"],
		["revoke"],
		["revoke", "x"],
		["list", "--project", "a", "extra"],
		["list", "--x"],
	]) {
		expect((await run(keysCommand, ...wrong)).exitCode).toBe(2);
	}
});
