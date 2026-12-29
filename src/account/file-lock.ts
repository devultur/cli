// Two commands that save a value in the same file at once: the second waits for the first, or it would undo its change.
import { createHash } from "node:crypto";
import { mkdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import type { CommandIo } from "../commands/types";
import { prepareConfigFolder } from "./session-store";

const RETRY_MS = 25;
/** Reading and writing one file takes milliseconds: a lock this old is from a program that was killed. */
const STALE_MS = 10_000;
const GIVE_UP_MS = 3 * STALE_MS;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** `true`: this program has it. Making a folder either works or says that it's there. */
const take = (lock: string): Promise<boolean> =>
	mkdir(lock).then(
		() => true,
		(error: NodeJS.ErrnoException) => {
			if (error.code === "EEXIST") return false;
			throw error;
		},
	);

export async function withFileLock<Result>(
	env: CommandIo["env"],
	path: string,
	work: () => Promise<Result>,
): Promise<Result> {
	const name = createHash("sha256").update(path).digest("hex").slice(0, 32);
	const lock = join(await prepareConfigFolder(env), `.lock-${name}`);
	const givesUpAt = performance.now() + GIVE_UP_MS;
	while (!(await take(lock))) {
		const taken = await stat(lock).catch(() => null);
		if (taken && Date.now() - taken.mtimeMs > STALE_MS) await rm(lock, { recursive: true, force: true });
		if (performance.now() > givesUpAt) throw new Error(`Another program is still changing ${path}. Try again.`);
		await sleep(RETRY_MS);
	}
	try {
		return await work();
	} finally {
		await rm(lock, { recursive: true, force: true });
	}
}
