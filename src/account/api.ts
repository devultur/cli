// The API of a signed in terminal: whose session it is, closing it, and `POST /v1/cli/run`, which does one operation.
import { DEFAULT_API_BASE_URL } from "@devultur/cloud";
import type { CommandIo } from "../commands/types";
import { readSession } from "./session-store";

const REQUEST_TIMEOUT_MS = 60_000;
const UNAUTHORIZED = 401;
const SIGN_IN = "Run devultur login";

export class CliError extends Error {
	constructor(
		readonly code: string,
		message: string,
		/** The HTTP status, or 0 when there was no answer. */
		readonly status = 0,
		readonly retryAfterSeconds: number | null = null,
	) {
		super(message);
	}
}

export interface SessionOwner {
	user: { name: string; email: string };
	deviceName: string;
	expiresAt: number;
	skipsApprovals: boolean;
}

export interface Approval {
	id: string;
	url: string;
	expiresAt: number;
}

export type RunAnswer =
	| { status: "done"; result: Record<string, unknown> }
	| { status: "waiting" | "denied" | "expired" | "outdated" }
	| { status: "approval_required"; approval: Approval };

/** With `approval`, the same request goes on: the service refuses an approval that was given for another one. */
export interface RunRequest {
	operation: string;
	input: Record<string, unknown>;
	approval?: string;
}

export const apiUrlOf = (env: CommandIo["env"]) => (env.DEVULTUR_API_URL || DEFAULT_API_BASE_URL).replace(/\/+$/, "");

async function failureOf(response: Response): Promise<CliError> {
	const body = ((await response.json().catch(() => null)) ?? {}) as { error?: string; code?: string };
	const { status } = response;
	const message = body.error ?? `Devultur answered ${status}`;
	const retryAfter = Number(response.headers.get("Retry-After")) || null;
	if (status !== UNAUTHORIZED) return new CliError(body.code ?? "request_failed", message, status, retryAfter);
	return new CliError("invalid_cli_session", `This terminal's session ended. ${SIGN_IN}`, status);
}

export class AccountApi {
	constructor(
		readonly apiUrl: string,
		private readonly token: string,
	) {}

	private async send<Answer>(method: string, path: string, body?: unknown): Promise<Answer> {
		const response = await fetch(`${this.apiUrl}${path}`, {
			method,
			headers: { Authorization: `Bearer ${this.token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
			...(body ? { body: JSON.stringify(body) } : {}),
			// The session only goes to the API that opened it.
			redirect: "error",
			signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
		}).catch((error: Error) => {
			throw new CliError("no_answer", `${this.apiUrl} didn't answer (${error.message})`);
		});
		if (!response.ok) throw await failureOf(response);
		return (await response.json().catch(() => {
			throw new CliError("no_answer", `${this.apiUrl} didn't finish its answer`);
		})) as Answer;
	}

	owner = () => this.send<SessionOwner>("GET", "/v1/cli/session");
	close = () => this.send<{ closed: true }>("DELETE", "/v1/cli/session");
	run = (request: RunRequest) => this.send<RunAnswer>("POST", "/v1/cli/run", request);
}

/** With this terminal's session, or an error that says how to get one. */
export async function signedInApi(env: CommandIo["env"]): Promise<AccountApi> {
	const apiUrl = apiUrlOf(env);
	const session = await readSession(env, apiUrl);
	if (session) return new AccountApi(apiUrl, session.token);
	throw new CliError("not_signed_in", `This terminal isn't signed in. ${SIGN_IN}`);
}
