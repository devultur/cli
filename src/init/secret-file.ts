// The app's API key in its local environment file, which must never reach git.
import { isApiKey } from "@devultur/cloud";
import { constants, existsSync } from "node:fs";
import { access, appendFile, lstat, realpath, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";
import type { Env } from "./convex";
import { asNewLine, BYTES, readBytes, valueIn, withValue } from "./env-file";
import { foldersUpFrom } from "./package-json";
import type { AppProject } from "./project";
import type { InitTools } from "./tools";

export const SECRET_NAME = "DEVULTUR_SECRET";
/** The comment of its line. It has an `=` because some versions of Node read one without it as part of what follows. */
const SECRET_NOTE = `${SECRET_NAME} = your Devultur API key, only for your server`;
export const DEV_VARS = ".dev.vars";
const LOCAL = ".env.local";
/** The one that wins in development. A build doesn't read it. */
const DEVELOPMENT_LOCAL = ".env.development.local";
/** The ones an app reads in development, the winning one first. */
const NEXT_FILES = [DEVELOPMENT_LOCAL, LOCAL, ".env.development", ".env"];
const VITE_FILES = [DEVELOPMENT_LOCAL, ".env.development", LOCAL, ".env"];

/** A key the app already has. */
export interface AppSecret {
	key: string;
	/** Where it is, to name it: "in .env.local". */
	place: string;
	/** How to remove it to connect another: "remove that line". */
	removal: string;
}

type AppFiles = Pick<AppProject, "root" | "dependencies" | "hasConvex">;

// Neither `next dev` nor TanStack Start read `.dev.vars` (Start does with Cloudflare's plugin): there it belongs to who deploys the app.
const ignoresDevVars = ({ dependencies }: AppFiles) =>
	dependencies.has("next") ||
	(dependencies.has("@tanstack/react-start") && !dependencies.has("@cloudflare/vite-plugin"));

/** A Cloudflare Worker that has `.dev.vars` doesn't read the others. */
const usesDevVars = (project: AppFiles) => !ignoresDevVars(project) && existsSync(join(project.root, DEV_VARS));

/** SvelteKit reads `.dev.vars` in `platform.env` and the others in `$env`. Where the app takes it from isn't known. */
export const readsEveryFile = ({ dependencies }: AppFiles) => dependencies.has("@sveltejs/kit");

const envFilesOf = ({ dependencies }: AppFiles) => (dependencies.has("next") ? NEXT_FILES : VITE_FILES);

/** Where the app may already have its key, the winning one first. */
function filesReadBy(project: AppFiles): string[] {
	if (!usesDevVars(project)) return envFilesOf(project);
	return readsEveryFile(project) ? [DEV_VARS, ...envFilesOf(project)] : [DEV_VARS];
}

/** What a file of the app says about the key: `null` if it doesn't name it. */
const secretIn = async ({ root }: AppFiles, file: string, variable = SECRET_NAME) =>
	valueIn(await readBytes(join(root, file)), variable);

/** The file the key goes in: one the app reads in development and no other hides. */
export async function secretFileOf(project: AppFiles, variable = SECRET_NAME): Promise<string> {
	if (usesDevVars(project)) return DEV_VARS;
	// In Next, `.env.local` wins in a build too: there it would hide the production key with a test one.
	if (await secretIn(project, ".env.production", variable)) return DEVELOPMENT_LOCAL;
	const files = envFilesOf(project);
	// An empty line in one that wins would leave the app without the key.
	for (const file of files.slice(0, files.indexOf(LOCAL))) {
		if ((await secretIn(project, file, variable)) !== null) return DEVELOPMENT_LOCAL;
	}
	return LOCAL;
}

/** The ones that also give the variable a value, and that `file` hides in development. */
export async function filesBehind(project: AppFiles, file: string, variable: string): Promise<string[]> {
	const files = filesReadBy(project);
	if (!files.includes(file)) return [];
	return filesWith(project, files.slice(files.indexOf(file) + 1), variable);
}

export async function filesWith(project: AppFiles, files: readonly string[], variable: string): Promise<string[]> {
	const values = await Promise.all(files.map((name) => secretIn(project, name, variable)));
	return files.filter((_name, index) => values[index]);
}

export const secretInFile = (key: string, file: string): AppSecret => ({
	key,
	place: `in ${file}`,
	removal: "remove that line",
});

/** What a header accepts: with anything else, `fetch` fails and its error shows the key. */
const VISIBLE_ASCII = /^[\x21-\x7E]+$/;

/** What isn't an API key may be the credential of a self-hosted Devultur: it isn't overwritten. */
export function assertApiKey(secret: AppSecret): AppSecret {
	if (isApiKey(secret.key) && VISIBLE_ASCII.test(secret.key)) return secret;
	throw new Error(
		`The ${SECRET_NAME} ${secret.place} isn't a Devultur API key, so it wasn't changed. To connect this app to Devultur, ${secret.removal} and run devultur init again.`,
	);
}

/** Where the one that isn't kept in any file is. */
export const TERMINAL = "in this terminal";

/** The key the app already has, so as not to ask for another. */
export async function readSecret(project: AppFiles, env: Env): Promise<AppSecret | null> {
	// The terminal's wins over the files, even when it is empty. It doesn't reach a Worker.
	const exported = usesDevVars(project) ? undefined : env[SECRET_NAME];
	if (exported === "" && !project.hasConvex) {
		throw new Error(
			`${SECRET_NAME} is empty in this terminal, and your app would use that one. Run unset ${SECRET_NAME} and try again.`,
		);
	}
	if (exported) return assertApiKey({ key: exported, place: TERMINAL, removal: `unset ${SECRET_NAME}` });
	for (const file of filesReadBy(project)) {
		const key = await secretIn(project, file);
		if (key) return assertApiKey(secretInFile(key, file));
		// Empty, but it wins: the app doesn't see the one in the files that follow.
		if (key === "") return null;
	}
	return null;
}

/** The key's file, checked. */
export interface SecretFile {
	/** As the app names it: ".env.local". */
	name: string;
	/** The real one, in case the app's is a link to another: it is the one that gets written and the one git may have. */
	path: string;
	/** The `.gitignore` it has to be added to, or `null` if git already ignores it. */
	gitignore: string | null;
	/** `false`: git couldn't say whether it already tracks it (it isn't installed, or the repository belongs to another user). */
	isGitSure: boolean;
}

async function realPathOf(path: string): Promise<string> {
	const target = await realpath(path).catch(() => null);
	if (target !== null) return target;
	const isBrokenLink = await lstat(path).then(
		(entry) => entry.isSymbolicLink(),
		() => false,
	);
	// Writing to it would create the other file, which nobody asked git about.
	if (isBrokenLink) throw new Error(`${path} is a link to a file that doesn't exist. Create it and try again.`);
	return path;
}

const isInRepository = (folder: string) => foldersUpFrom(folder).some((parent) => existsSync(join(parent, ".git")));

/** A file git already tracks is committed with the key even if it is in `.gitignore`. */
async function isKnownUntracked(path: string, { run }: InitTools): Promise<boolean> {
	const name = basename(path);
	const { exitCode } = await run(["git", "ls-files", "--error-unmatch", name], { cwd: dirname(path) });
	if (exitCode !== 0) return exitCode === 1 || !isInRepository(dirname(path));
	throw new Error(`${path} is already in git, and the key would be too. Run git rm --cached ${name} and try again.`);
}

/** Only 0 says git ignores it and only 1 says it doesn't. With any other it isn't known. */
const askIfIgnored = async (path: string, { run }: InitTools) =>
	(await run(["git", "check-ignore", "--quiet", basename(path)], { cwd: dirname(path) })).exitCode;

async function missingGitignore(root: string, path: string, tools: InitTools): Promise<string | null> {
	const [folder, name] = [dirname(path), basename(path)];
	const exitCode = await askIfIgnored(path, tools);
	if (exitCode === 0) return null;
	const gitignore = join(folder, ".gitignore");
	if (exitCode === 1) return gitignore;
	const isInApp = !relative(await realpath(root), folder).startsWith("..");
	// A linked file in a folder that is neither the app's nor a repository's doesn't reach either.
	if (!isInApp && !isInRepository(folder)) return null;
	return (await readBytes(gitignore)).split(/\r?\n/).includes(name) ? null : gitignore;
}

/** That it can be read and written: what couldn't be read would be lost on saving. */
async function assertUsable(path: string): Promise<void> {
	const entry = await stat(path).catch(() => null);
	if (entry && !entry.isFile()) throw new Error(`${path} isn't a file, and the key goes in one. Nothing was changed.`);
	const [target, mode] = entry ? [path, constants.R_OK | constants.W_OK] : [dirname(path), constants.W_OK];
	await access(target, mode).catch((error: NodeJS.ErrnoException) => {
		throw new Error(`${path} can't be written (${error.code}), and the key wouldn't be saved. Nothing was changed.`);
	});
}

/** That there is somewhere to save the key without it reaching git. It changes nothing. */
export async function checkSecretFile(project: AppFiles, name: string, tools: InitTools): Promise<SecretFile> {
	const path = await realPathOf(join(project.root, name));
	const isGitSure = await isKnownUntracked(path, tools);
	const gitignore = await missingGitignore(project.root, path, tools);
	await assertUsable(path);
	if (gitignore) await assertUsable(gitignore);
	return { name, path, gitignore, isGitSure };
}

/** Adds it to `.gitignore`, and asks git whether that is enough: to git, a name with `[` is a pattern. */
async function keepOutOfGit({ path, gitignore }: SecretFile, tools: InitTools): Promise<void> {
	if (!gitignore) return;
	const rules = await readBytes(gitignore);
	// If it is already the last rule, another one changes nothing: git doesn't read a `.gitignore` that is a link.
	const isLastRule = rules.trimEnd().split(/\r?\n/).at(-1) === basename(path);
	if (!isLastRule) await appendFile(gitignore, asNewLine(rules, basename(path)));
	if ((await askIfIgnored(path, tools)) !== 1) return;
	throw new Error(
		`Git doesn't ignore ${path}, even with a line in ${gitignore}, and the key would end up in it. Make git ignore that file and try again.`,
	);
}

/** The key's file, ready to receive it. It goes before asking for the key, which is shown only once. */
export async function prepareSecretFile(project: AppFiles, name: string, tools: InitTools): Promise<SecretFile> {
	const file = await checkSecretFile(project, name, tools);
	await keepOutOfGit(file, tools);
	return file;
}

/** Saves the key in a file and returns how it ended up. */
export async function saveSecret(
	project: AppFiles,
	{ name, key }: { name: string; key: string },
	{ env, tools }: { env: Env; tools: InitTools },
): Promise<SecretFile> {
	// Minutes went by while someone approved: the app may have got one some other way, and a `git stash` takes what was added to
	// `.gitignore` with it.
	const secret = await readSecret(project, env);
	if (secret) throw new Error(`There's a ${SECRET_NAME} ${secret.place} now, so it wasn't changed.`);
	const file = await prepareSecretFile(project, name, tools);
	const text = withValue(await readBytes(file.path), SECRET_NAME, key, SECRET_NOTE);
	await writeFile(file.path, text, { encoding: BYTES, mode: 0o600 });
	return file;
}
