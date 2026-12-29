// Replaces a file without the risk of leaving half of it: written aside and then renamed.
import { chmod, chown, mkdtemp, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

/** A file that's mounted on its own, as in a container, can't be renamed over. Neither can another user's keep its owner. */
const NOT_REPLACEABLE = new Set(["EBUSY", "EPERM", "EACCES", "EXDEV"]);

interface WriteOptions {
	encoding?: BufferEncoding;
	/** Without it, the permissions of the file that's there. */
	mode?: number;
}

export async function replaceFile(
	target: string,
	text: string,
	{ encoding = "utf8", mode: wanted }: WriteOptions = {},
): Promise<void> {
	// A link stays, and leads to the new content.
	const path = await realpath(target).catch(() => target);
	const current = await stat(path).catch(() => null);
	// A new one is only for its user.
	const mode = wanted ?? (current ? current.mode & 0o777 : 0o600);
	let folder: string | null = null;
	try {
		// Next to the file, to be able to rename it. If the program is killed here, git doesn't take what stays.
		folder = await mkdtemp(join(dirname(path), ".devultur-"));
		await writeFile(join(folder, ".gitignore"), "*\n");
		const draft = join(folder, "draft");
		await writeFile(draft, text, { encoding, mode: 0o600, flag: "wx" });
		const { uid, gid } = await stat(draft);
		if (current && (current.uid !== uid || current.gid !== gid)) await chown(draft, current.uid, current.gid);
		if (mode !== 0o600) await chmod(draft, mode);
		await rename(draft, path);
	} catch (error) {
		if (!current || !NOT_REPLACEABLE.has((error as NodeJS.ErrnoException).code ?? "")) throw error;
		await writeFile(path, text, { encoding });
		// It's written: only its owner can change this.
		if (wanted !== undefined) await chmod(path, mode).catch(() => {});
	} finally {
		if (folder) await rm(folder, { recursive: true, force: true }).catch(() => {});
	}
}
