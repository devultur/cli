import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { API_URL, fakeAccount, refused, TOKEN, terminal } from "./account-test-support";
import { loginCommand, logoutCommand, whoamiCommand } from "./commands/login";
import { projectsCommand } from "./commands/projects";

const OWNER = {
	user: { name: "Ana", email: "ana@example.com" },
	deviceName: "ana@laptop",
	expiresAt: Date.UTC(2027, 0, 28),
	skipsApprovals: false,
};
const START = { code: "BCDF-GHJK", url: "https://dash.example.com/auth/cli?code=BCDF-GHJK", expiresAt: 1 };
const OPENED = { status: "connected", session: { token: TOKEN, expiresAt: 5, skipsApprovals: false } };
const signIn = {
	"POST /v1/cli/login": START,
	"POST /v1/cli/login/claim": [{ status: "waiting" }, OPENED],
	"GET /v1/cli/session": OWNER,
};

afterEach(() => void vi.unstubAllGlobals());

it("signs in through the browser, and keeps the session in a file only its user reads", async () => {
	const { requests } = fakeAccount(signIn);
	const { run, sessionFile, modeOf, openedUrls } = await terminal({ isSignedIn: false });
	const { exitCode, all } = await run(loginCommand);
	expect(exitCode).toBe(0);
	expect(requests[0]?.body).toMatchObject({ kind: "session", deviceName: expect.any(String) });
	expect(openedUrls).toEqual([START.url]);
	expect(all).toContain("BCDF-GHJK");
	expect(all).toContain("Signed in as Ana (ana@example.com) until 2027-01-28.");
	expect(all).toContain("wait for your approval");
	expect(all).not.toContain(TOKEN);
	expect(JSON.parse(await readFile(sessionFile, "utf8"))).toEqual({ [API_URL]: { token: TOKEN, expiresAt: 5 } });
	expect(await modeOf(sessionFile)).toBe(0o600);
	expect(await modeOf(join(sessionFile, ".."))).toBe(0o700);
});

it("doesn't open a second session, and does once the first one ended", async () => {
	const first = fakeAccount(signIn);
	const { run } = await terminal();
	expect((await run(loginCommand)).output).toContain("run devultur logout first");
	expect(first.requests.map(({ method }) => method)).toEqual(["GET"]);

	const second = fakeAccount({ ...signIn, "GET /v1/cli/session": [refused(401, "invalid_cli_session"), OWNER] });
	expect((await run(loginCommand)).exitCode).toBe(0);
	expect(second.requests.some(({ url }) => url.endsWith("/claim"))).toBe(true);
});

it("closes a session it couldn't save, instead of leaving it open", async () => {
	const { requests } = fakeAccount({ ...signIn, "DELETE /v1/cli/session": { closed: true } });
	const { run, env } = await terminal({ isSignedIn: false });
	await chmod(env.XDG_CONFIG_HOME, 0o500);
	expect((await run(loginCommand)).exitCode).toBe(1);
	expect(requests.at(-1)).toMatchObject({ method: "DELETE", authorization: `Bearer ${TOKEN}` });
});

it("doesn't ask for a session if the file with the others can't be read", async () => {
	const { requests } = fakeAccount(signIn);
	const { run, sessionFile } = await terminal({ isSignedIn: false });
	await mkdir(sessionFile, { recursive: true });
	expect((await run(loginCommand)).error).toContain("can't be read");
	expect(requests).toEqual([]);
});

it("signs out, and forgets a session that had already ended", async () => {
	for (const reply of [{ closed: true }, refused(401, "invalid_cli_session")]) {
		fakeAccount({ "DELETE /v1/cli/session": reply });
		const { run, sessionFile } = await terminal();
		expect((await run(logoutCommand)).exitCode).toBe(0);
		expect(await readFile(sessionFile, "utf8")).not.toContain(TOKEN);
	}
});

it("keeps the session if it couldn't be closed, to try again", async () => {
	fakeAccount({ "DELETE /v1/cli/session": new Error("offline") });
	const { run, sessionFile } = await terminal();
	const { exitCode, error } = await run(logoutCommand);
	expect(exitCode).toBe(1);
	expect(error).toContain("offline");
	expect(await readFile(sessionFile, "utf8")).toContain(TOKEN);
});

it("only sends a session to the API that opened it", async () => {
	const { requests } = fakeAccount({ "projects.list": { status: "done", result: { projects: [] } } });
	const { run, env } = await terminal();
	await run(projectsCommand, "list");
	expect(requests[0]?.authorization).toBe(`Bearer ${TOKEN}`);
	env.DEVULTUR_API_URL = "https://media.other.example";
	const { exitCode, error } = await run(projectsCommand, "list");
	expect(exitCode).toBe(1);
	expect(error).toContain("isn't signed in");
	expect(requests).toHaveLength(1);
});

it("says to sign in without a session, or with one that ended", async () => {
	const { requests } = fakeAccount({ "projects.list": refused(401, "invalid_cli_session") });
	const signedOut = await terminal({ isSignedIn: false });
	const { exitCode, json } = await signedOut.run(projectsCommand, "list", "--json");
	expect([exitCode, json().code]).toEqual([1, "not_signed_in"]);
	expect(requests).toEqual([]);
	const ended = await (await terminal()).run(projectsCommand, "list");
	expect(ended.error).toContain("session ended. Run devultur login");
});

it("whoami refuses what it doesn't know", async () => {
	fakeAccount();
	const { run } = await terminal();
	expect((await run(whoamiCommand, "--what")).exitCode).toBe(2);
	expect((await run(loginCommand, "extra")).exitCode).toBe(2);
});

it("doesn't send, or show, a session that isn't one", async () => {
	const { requests } = fakeAccount();
	const { run, sessionFile } = await terminal();
	await writeFile(sessionFile, JSON.stringify({ [API_URL]: { token: `${TOKEN}\nx`, expiresAt: 1 } }));
	const { all } = await run(projectsCommand, "list");
	expect(all).toContain("isn't signed in");
	expect(all).not.toContain(TOKEN);
	expect(requests).toEqual([]);
});
