// Where this computer keeps the sessions of `devultur login`: one per API, in a file only its user can read.
import { randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { CommandIo } from "../commands/types";

type Env = CommandIo["env"];

export interface StoredSession {
	token: string;
	expiresAt: number;
}

export const configFolder = (env: Env) => join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "devultur");
const fileOf = (env: Env) => join(configFolder(env), "sessions.json");

function isSession(value: unknown): value is StoredSession {
	const { token, expiresAt } = (value ?? {}) as Partial<StoredSession>;
	// With anything else, `fetch` fails and its error shows the whole header.
	return typeof token === "string" && /^[\x21-\x7E]+$/.test(token) && typeof expiresAt === "number";
}

async function readAll(env: Env): Promise<Record<string, unknown>> {
	const text = await readFile(fileOf(env), "utf8").catch((error: NodeJS.ErrnoException) => {
		if (error.code === "ENOENT") return "{}";
		throw new Error(`${fileOf(env)} can't be read (${error.code})`);
	});
	try {
		const sessions: unknown = JSON.parse(text);
		return sessions && typeof sessions === "object" ? { ...sessions } : {};
	} catch {
		// A broken file only means signing in again.
		return {};
	}
}

/** Only for its user, and out of git: some people keep their configuration in a repository. */
export async function prepareConfigFolder(env: Env): Promise<string> {
	const folder = configFolder(env);
	await mkdir(folder, { recursive: true, mode: 0o700 });
	await chmod(folder, 0o700);
	await writeFile(join(folder, ".gitignore"), "*\n", { flag: "wx" }).catch((error: NodeJS.ErrnoException) => {
		if (error.code !== "EEXIST") throw error;
	});
	return folder;
}

/** Written aside and then renamed: a cut in the middle can't leave half a file. */
async function writeAll(env: Env, sessions: Record<string, unknown>): Promise<void> {
	const folder = await prepareConfigFolder(env);
	const draft = join(folder, `.sessions-${randomBytes(6).toString("hex")}`);
	try {
		await writeFile(draft, `${JSON.stringify(sessions, null, "\t")}\n`, { mode: 0o600, flag: "wx" });
		await rename(draft, fileOf(env));
	} catch (error) {
		await rm(draft, { force: true });
		throw error;
	}
}

/** The session for that API. A session is only ever sent to the API that opened it. */
export async function readSession(env: Env, apiUrl: string): Promise<StoredSession | null> {
	const session = (await readAll(env))[apiUrl];
	return isSession(session) ? session : null;
}

export async function saveSession(env: Env, apiUrl: string, session: StoredSession): Promise<void> {
	const { token, expiresAt } = session;
	await writeAll(env, { ...(await readAll(env)), [apiUrl]: { token, expiresAt } });
}

export async function forgetSession(env: Env, apiUrl: string): Promise<void> {
	const { [apiUrl]: _forgotten, ...others } = await readAll(env);
	await writeAll(env, others);
}
