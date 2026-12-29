// Copies of an app's env files and of a project's settings, outside the repository and readable only by the person.
import { randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, normalize } from "node:path";
import type { CommandIo } from "../commands/types";
import { BYTES } from "../init/env-file";
import type { InitTools } from "../init/tools";
import { CliError } from "./api";
import { type ProjectFile, parseProjectFile, printProjectFile } from "./project-file";
import { configFolder, prepareConfigFolder } from "./session-store";

type Env = CommandIo["env"];

/** The ones made before or after a change. Those a person asks for are never removed. */
const MAX_AUTOMATIC = 20;
const ID = /^\d{8}-\d{6}-[0-9a-f]{6}$/;
const ENV_FILE = /^(?:\.env|\.dev\.vars)(?:\.[\w.-]+)?$/;
/** Examples have no values, and they're in the repository. */
const EXAMPLE = /\.(?:example|sample|template|dist)$/;
const [MANIFEST, SETTINGS] = ["backup.json", "settings.json"];

export interface Backup {
	id: string;
	createdAt: number;
	/** The app's folder. */
	folder: string;
	/** What it was made for: "before changing the settings". `null`: the person asked for it. */
	reason: string | null;
	files: string[];
	/** The project whose settings it has. */
	project: string | null;
}

export interface BackupContent {
	root: string;
	reason: string | null;
	/** Path from the app's folder, and content, of each env file. */
	files: ReadonlyMap<string, string>;
	settings: Required<ProjectFile> | null;
	/** Another backup in use, which can't be removed to make room for this one. */
	inUse?: string;
	/** The change isn't done yet: `makeRoom` removes the old ones once it is. */
	isTentative?: boolean;
}

/** A path inside the app's folder, in the way it's written in the manifest. */
const isInside = (path: unknown): path is string =>
	typeof path === "string" && path !== "" && !isAbsolute(path) && !normalize(path).startsWith("..");

/** Its name in the backup's folder, where there are no folders. */
const storedName = (path: string) => `env-${encodeURIComponent(path)}`;

const foldersOf = (env: Env) => join(configFolder(env), "backups");

/** The app's env files that aren't in git, which already keeps the others. `also`: those with another name or place. */
export async function envFilesOf(
	root: string,
	{ run }: Pick<InitTools, "run">,
	also: readonly string[] = [],
): Promise<Map<string, string>> {
	const entries = await readdir(root, { withFileTypes: true });
	const names = entries
		.filter((entry) => !entry.isDirectory() && ENV_FILE.test(entry.name) && !EXAMPLE.test(entry.name))
		.map(({ name }) => name)
		.sort();
	const files = new Map<string, string>();
	for (const name of new Set([...names, ...also])) {
		// The real file: a link kept in git can lead to one that isn't.
		const path = await realpath(join(root, name)).catch(() => join(root, name));
		const isInGit = await run(["git", "ls-files", "--error-unmatch", basename(path)], { cwd: dirname(path) });
		if (isInGit.exitCode === 0) continue;
		const text = await readFile(path, BYTES).catch((error: NodeJS.ErrnoException) => {
			// One that isn't there, or a link to nothing: it has no values to lose.
			if (error.code === "ENOENT") return null;
			throw error;
		});
		if (text !== null) files.set(name, text);
	}
	return files;
}

function newId(now: number): string {
	const [day = "", time = ""] = new Date(now).toISOString().split("T");
	return `${day.replaceAll("-", "")}-${time.slice(0, 8).replaceAll(":", "")}-${randomBytes(3).toString("hex")}`;
}

function parseManifest(text: string, id: string): Backup | null {
	try {
		const { createdAt, folder, reason, files, project } = JSON.parse(text) as Backup;
		const isValid =
			typeof createdAt === "number" && typeof folder === "string" && Array.isArray(files) && files.every(isInside);
		return isValid ? { id, createdAt, folder, reason: reason ?? null, files, project: project ?? null } : null;
	} catch {
		return null;
	}
}

/** From the newest to the oldest. */
export async function listBackups(env: Env): Promise<Backup[]> {
	const ids = await readdir(foldersOf(env)).catch((error: NodeJS.ErrnoException) => {
		if (error.code === "ENOENT") return [];
		throw error;
	});
	const backups = await Promise.all(
		ids
			.filter((id) => ID.test(id))
			.map(async (id) => parseManifest(await readFile(join(foldersOf(env), id, MANIFEST), "utf8").catch(() => ""), id)),
	);
	return backups
		.filter((backup) => backup !== null)
		.sort((left, right) => right.createdAt - left.createdAt || right.id.localeCompare(left.id));
}

/** Not being able to is no reason to stop the change that made a new one. */
async function removeOldAutomatic(env: Env, folder: string, kept: ReadonlyArray<string | undefined>): Promise<void> {
	const automatic = (await listBackups(env)).filter((backup) => backup.reason !== null && backup.folder === folder);
	const old = automatic.slice(MAX_AUTOMATIC).filter(({ id }) => !kept.includes(id));
	await Promise.all(old.map(({ id }) => removeBackup(env, id)));
}

export const makeRoom = (env: Env, { id, folder }: Backup, inUse?: string): Promise<void> =>
	removeOldAutomatic(env, folder, [id, inUse]).catch(() => {});

export const removeBackup = (env: Env, id: string): Promise<void> =>
	rm(join(foldersOf(env), id), { recursive: true, force: true }).catch(() => {});

export async function saveBackup(
	env: Env,
	{ root, reason, files, settings, inUse, isTentative }: BackupContent,
): Promise<Backup> {
	const createdAt = Date.now();
	const folder = await realpath(root);
	const project = settings?.project ?? null;
	const backup: Backup = { id: newId(createdAt), createdAt, folder, reason, files: [...files.keys()], project };
	const place = join(foldersOf(env), backup.id);
	// Written aside and then renamed: one that was cut in the middle isn't in the list.
	const draft = join(foldersOf(env), `.${backup.id}`);
	await prepareConfigFolder(env);
	await mkdir(draft, { recursive: true, mode: 0o700 });
	try {
		const write = (name: string, text: string, encoding: BufferEncoding = "utf8") =>
			writeFile(join(draft, name), text, { encoding, mode: 0o600, flag: "wx" });
		for (const [name, text] of files) await write(storedName(name), text, BYTES);
		if (settings) await write(SETTINGS, printProjectFile(settings));
		await write(MANIFEST, `${JSON.stringify(backup, null, "\t")}\n`);
		await rename(draft, place);
	} catch (error) {
		await rm(draft, { recursive: true, force: true });
		throw error;
	}
	if (reason !== null && !isTentative) await makeRoom(env, backup, inUse);
	return backup;
}

export async function findBackup(env: Env, id: string): Promise<Backup> {
	const backup = (await listBackups(env)).find((candidate) => candidate.id === id);
	if (backup) return backup;
	throw new CliError("backup_not_found", `There's no backup ${id}. See them with devultur backups list`);
}

export const readBackupFile = (env: Env, { id }: Backup, name: string) =>
	readFile(join(foldersOf(env), id, storedName(name)), BYTES);

export async function readBackupSettings(env: Env, backup: Backup): Promise<ProjectFile> {
	if (backup.project === null) throw new CliError("no_settings", `The backup ${backup.id} has no settings`);
	return parseProjectFile(await readFile(join(foldersOf(env), backup.id, SETTINGS), "utf8"), `The backup ${backup.id}`);
}
