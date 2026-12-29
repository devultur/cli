// Connects this terminal: asks for a code, waits for the person to approve it in the browser and picks up what they gave it, a
// project's key (`devultur init`) or a session of their account (`devultur login`).
// The terminal makes up a secret and sends only its hash; whoever sees the link or the code can't pick anything up.
import { createHash, randomBytes } from "node:crypto";
import type { InitTools } from "./tools";

const POLL_MS = 3_000;
const DEFAULT_RETRY_SECONDS = 60;
const REQUEST_TIMEOUT_MS = 30_000;
/** The service says when the code expires. This ends the wait if it stopped answering: codes last 15 minutes. */
const GIVE_UP_MS = 20 * 60_000;

export interface ConnectedProject {
	key: string;
	keyName: string;
	project: { name: string; slug: string };
}

interface StartedLogin {
	code: string;
	url: string;
}

export interface OpenedSession {
	session: { token: string; expiresAt: number; skipsApprovals: boolean };
}

type LoginAnswer<Granted> = { status: "waiting" | "expired" | "denied" } | ({ status: "connected" } & Granted);

export interface LoginOptions {
	apiUrl: string;
	/** Who approves sees it, to recognize their machine. */
	deviceName: string;
	log: (line: string) => void;
	tools: Pick<InitTools, "openUrl" | "sleep">;
}

const post = (url: string, body: unknown) =>
	fetch(url, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
		signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
	});

async function start(apiUrl: string, secret: string, request: object): Promise<StartedLogin> {
	const secretHash = createHash("sha256").update(secret).digest("hex");
	const response = await post(`${apiUrl}/v1/cli/login`, { secretHash, ...request }).catch((error: Error) => {
		throw new Error(`${apiUrl} didn't answer (${error.message}). Check your connection and try again.`);
	});
	if (response.ok) return (await response.json()) as StartedLogin;
	const { error } = ((await response.json().catch(() => null)) ?? {}) as { error?: string };
	throw new Error(`Devultur didn't start the connection (${response.status}): ${error ?? "try again in a minute"}`);
}

/** What the service answers, or how many ms to wait before asking again: a network cut doesn't lose the connection. */
async function ask<Granted>(apiUrl: string, secret: string): Promise<LoginAnswer<Granted> | number> {
	const response = await post(`${apiUrl}/v1/cli/login/claim`, { secret }).catch(() => null);
	if (response?.status === 429) return (Number(response.headers.get("Retry-After")) || DEFAULT_RETRY_SECONDS) * 1_000;
	if (!response?.ok) return POLL_MS;
	return ((await response.json().catch(() => null)) as LoginAnswer<Granted> | null) ?? POLL_MS;
}

async function waitForApproval<Granted>(
	{ apiUrl, log, tools }: LoginOptions,
	{ request, command }: { request: object; command: string },
): Promise<Granted> {
	const secret = randomBytes(32).toString("base64url");
	const { code, url } = await start(apiUrl, secret, request);
	log(`\nOpen this page and check that it shows the code ${code}:\n  ${url}\n`);
	tools.openUrl(url);
	log("Waiting for you in the browser...");

	// It isn't the machine's time, which can change during the wait and may not be the service's.
	const givesUpAt = performance.now() + GIVE_UP_MS;
	while (performance.now() < givesUpAt) {
		const answer = await ask<Granted>(apiUrl, secret);
		if (typeof answer !== "number") {
			if (answer.status === "connected") return answer;
			if (answer.status === "denied") throw new Error("The connection was refused in the browser.");
			if (answer.status === "expired") break;
		}
		await tools.sleep(typeof answer === "number" ? answer : POLL_MS);
	}
	throw new Error(`The code expired. Run ${command} again to get a new one.`);
}

/** The person chooses the project in the browser, and the terminal receives a key of it. */
export const connectTerminal = (options: LoginOptions) =>
	waitForApproval<ConnectedProject>(options, {
		request: { deviceName: options.deviceName },
		command: "devultur init",
	});

/** A session of the account: it works on the person's projects with their permissions. */
export const openSession = (options: LoginOptions) =>
	waitForApproval<OpenedSession>(options, {
		request: { deviceName: options.deviceName, kind: "session" },
		command: "devultur login",
	});
