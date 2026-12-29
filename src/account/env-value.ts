// Saves a secret the service shows once in an env file of the app, out of git. The commands never print it: a coding agent reads
// what they answer.
import { readFile, realpath } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import type { CommandIo } from "../commands/types";
import { BYTES, valueIn, withValue } from "../init/env-file";
import { type AppProject, detectProject } from "../init/project";
import { checkSecretFile, filesBehind, filesWith, prepareSecretFile, secretFileOf } from "../init/secret-file";
import type { CommandContext } from "./action";
import { type Backup, envFilesOf, saveBackup } from "./backups";
import { withFileLock } from "./file-lock";
import { replaceFile } from "./safe-write";
import { UsageError } from "./usage-error";

const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** Frameworks read it in a production build, and it stays out of git. */
const PRODUCTION_FILE = ".env.production.local";

export interface EnvTarget {
	/** As the person wrote it, from the app's folder. */
	file: string;
	variable: string;
}

interface AppPlace {
	context: Pick<CommandContext, "root" | "tools">;
	env: CommandIo["env"];
}

interface TargetRequest {
	file: string | undefined;
	variable: string;
	isLive: boolean;
}

interface EnvBackup {
	reason: string;
	/** Env files with another name or in another folder. */
	also?: readonly string[];
	inUse?: string;
}

/** A copy of the app's env files, or `null` if it has none. */
export async function backUpEnvFiles(
	{ context: { root, tools }, env }: AppPlace,
	{ reason, also, inUse }: EnvBackup,
): Promise<Backup | null> {
	const files = await envFilesOf(root, tools, also);
	return files.size > 0 ? saveBackup(env, { root, reason, files, settings: null, inUse }) : null;
}

/** A new secret isn't shown again: losing the file would lose it. It's already saved, so a failure here only is a warning. */
export async function backUpNewSecret(place: AppPlace, { file, variable }: EnvTarget): Promise<string[]> {
	try {
		await backUpEnvFiles(place, { reason: `after saving ${variable}`, also: [file] });
		return [];
	} catch (error) {
		return [`It has no backup: ${(error as Error).message}`];
	}
}

/** A linked folder can be anywhere. */
async function isFolderInside(root: string, folder: string): Promise<boolean> {
	const [realRoot, realFolder] = await Promise.all([realpath(root), realpath(folder).catch(() => folder)]);
	const path = relative(realRoot, realFolder);
	return !path.startsWith("..") && !isAbsolute(path);
}

export async function envTargetOf({ root }: CommandContext, request: TargetRequest): Promise<EnvTarget> {
	const { file, variable, isLive } = request;
	if (!VARIABLE_NAME.test(variable)) throw new UsageError(`${variable} can't be the name of a variable`);
	if (file) {
		const path = relative(root, resolve(root, file));
		const isInside = path && !path.startsWith("..") && !isAbsolute(path);
		if (isInside && (await isFolderInside(root, dirname(resolve(root, file))))) return { file: path, variable };
		throw new UsageError("--file has to be inside this folder");
	}
	if (isLive) return { file: PRODUCTION_FILE, variable };
	const project = await detectProject(root);
	return { file: project ? await secretFileOf(project, variable) : ".env.local", variable };
}

/** A file that isn't there yet is empty. One that can't be read must not be replaced. */
const contentOf = (path: string) =>
	readFile(path, BYTES).catch((error: NodeJS.ErrnoException) => {
		if (error.code === "ENOENT") return "";
		throw error;
	});

const appIn = (root: string) => ({ root, dependencies: new Set<string>(), hasConvex: false });

async function freeTextOf(path: string, { file, variable }: EnvTarget): Promise<string> {
	const text = await contentOf(path);
	if (!valueIn(text, variable)) return text;
	throw new Error(
		`${file} already has a ${variable}, and it isn't replaced. Remove that line, or use another --file or --var.`,
	);
}

/** The ones that also have the variable, and that the app stops using it from. */
const filesHidden = (project: AppProject, { file, variable }: EnvTarget): Promise<string[]> =>
	file === PRODUCTION_FILE
		? filesWith(project, [".env.production", ".env"], variable)
		: filesBehind(project, file, variable);

/** Whether the secret can be saved there, before anything is asked. It changes nothing. Gives what's good to know. */
export async function checkEnvTarget({ root, tools }: CommandContext, target: EnvTarget): Promise<string[]> {
	const { file, variable } = target;
	const checked = await checkSecretFile(appIn(root), file, tools);
	await freeTextOf(checked.path, target);
	const project = await detectProject(root);
	const behind = project ? await filesHidden(project, target) : [];
	return [
		...(checked.isGitSure ? [] : [`Git couldn't say if ${file} is already in it. Check it before you commit.`]),
		...(behind.length > 0 ? [`Your app will use it instead of the ${variable} in ${behind.join(", ")}.`] : []),
	];
}

/** Adds it to the file, and reads it back: a program that isn't this one could be writing it too. */
async function addValue(path: string, target: EnvTarget, { value, note }: EnvValue): Promise<void> {
	const text = await freeTextOf(path, target);
	await replaceFile(path, withValue(text, target.variable, value, `${target.variable} = ${note}`), { encoding: BYTES });
	if (valueIn(await contentOf(path), target.variable) === value) return;
	throw new Error(`Something else is changing ${target.file}, and the secret isn't in it.`);
}

interface EnvValue {
	value: string;
	note: string;
}

/** Leaves the file out of git and ready, before asking for a secret that's shown once. */
export const prepareEnvTarget = ({ root, tools }: AppPlace["context"], { file }: EnvTarget) =>
	prepareSecretFile(appIn(root), file, tools);

/** Minutes may have passed since the check, waiting for an approval: it's checked again. Gives what's good to know. */
export async function saveEnvValue(place: AppPlace, target: EnvTarget, value: EnvValue): Promise<string[]> {
	const { path } = await prepareEnvTarget(place.context, target);
	await withFileLock(place.env, path, () => addValue(path, target, value));
	return backUpNewSecret(place, target);
}
