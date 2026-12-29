// Puts the env files of a backup in an app's folder. Another app doesn't get the Devultur keys: they'd open the first one's files.
import { readdir, readFile, realpath } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { CommandIo } from "../commands/types";
import { BYTES, valueIn, withoutLine, withValue } from "../init/env-file";
import { checkSecretFile, prepareSecretFile } from "../init/secret-file";
import type { CommandContext } from "./action";
import { type Backup, readBackupFile } from "./backups";
import { WEBHOOK_SECRET_NOTE } from "./env-value-note";
import { withFileLock } from "./file-lock";
import { replaceFile } from "./safe-write";

export interface RestoredFile {
	name: string;
	text: string;
	/** `null`: there isn't one now. */
	current: string | null;
}

export interface RestorePlan {
	files: RestoredFile[];
	isAnotherApp: boolean;
	/** The variables that stay as this folder has them. */
	ownVariables: string[];
	warnings: string[];
}

/** Anywhere: also in a comment, or inside a longer value. */
const DEVULTUR_KEY = /dvt_(?:live|test|cli)_[\w-]+/g;
/** Webhook secrets start like those of other services: these are the ones this CLI saved, or with its names. */
const NOTED_SECRET = new RegExp(`(${WEBHOOK_SECRET_NOTE}\\r?\\n[^\\r\\n]*?)whsec_[\\w+/=-]+`, "g");
const NAMED_SECRET = /(DEVULTUR_\w*["'`\s:=]+)whsec_[\w+/=-]+/g;

function withoutDevulturSecrets(text: string): string {
	const next = text.replace(DEVULTUR_KEY, "").replace(NOTED_SECRET, "$1").replace(NAMED_SECRET, "$1");
	// A value can have several.
	return next === text ? text : withoutDevulturSecrets(next);
}

const VARIABLE = /^\s*(?:export\s+)?([\w.-]+)\s*[=:]/gm;
const variablesIn = (text: string) => [...new Set([...text.matchAll(VARIABLE)].map(([, name = ""]) => name))];

interface Texts {
	/** The backup's, without its Devultur secrets. */
	text: string;
	saved: string;
	current: string;
}

/** What stays from this folder: its own Devultur secrets, and its value for the ones the backup lost. */
function ownVariablesIn({ text, saved, current }: Texts): string[] {
	const stripped = withoutDevulturSecrets(current);
	return variablesIn(current).filter((name) => {
		const value = valueIn(current, name);
		if (!value) return false;
		const isLost = valueIn(text, name) === "" && Boolean(valueIn(saved, name));
		return isLost || valueIn(stripped, name) !== value;
	});
}

/** Without the lines that were left empty, if they would hide the value that another env file of this folder has. */
async function withoutHiding(text: string, { saved, name, root }: { saved: string; name: string; root: string }) {
	const emptied = variablesIn(text).filter((variable) => valueIn(text, variable) === "" && valueIn(saved, variable));
	const folder = dirname(join(root, name));
	const others = (await readdir(folder)).filter((other) => other.startsWith(".env") && other !== basename(name));
	const texts = await Promise.all(others.map((other) => readFile(join(folder, other), BYTES).catch(() => "")));
	const hiding = emptied.filter((variable) => texts.some((other) => valueIn(other, variable)));
	return hiding.reduce(withoutLine, text);
}

const contentOf = (path: string) =>
	readFile(path, BYTES).catch((error: NodeJS.ErrnoException) => {
		if (error.code === "ENOENT") return null;
		throw error;
	});

const appIn = (root: string) => ({ root, dependencies: new Set<string>(), hasConvex: false });

/** What would be in each file, once it's known that it can be written. Those that are already the same aren't there. */
export async function planRestore(
	{ context: { root, tools }, env }: { context: CommandContext; env: CommandIo["env"] },
	backup: Backup,
	{ isWithKeys }: { isWithKeys: boolean },
): Promise<RestorePlan> {
	const isAnotherApp = (await realpath(root)) !== backup.folder;
	const plan: RestorePlan = { files: [], isAnotherApp, ownVariables: [], warnings: [] };
	for (const name of backup.files) {
		const saved = await readBackupFile(env, backup, name);
		const current = await contentOf(join(root, name));
		let text = saved;
		if (isAnotherApp && !isWithKeys) {
			text = await withoutHiding(withoutDevulturSecrets(saved), { saved, name, root });
			const own = ownVariablesIn({ text, saved, current: current ?? "" });
			for (const variable of own) {
				text = withValue(
					text,
					variable,
					valueIn(current ?? "", variable) ?? "",
					`${variable} = the one of this folder`,
				);
			}
			plan.ownVariables.push(...own);
		}
		if (current === text) continue;
		const { isGitSure } = await checkSecretFile(appIn(root), name, tools);
		if (!isGitSure) plan.warnings.push(`Git couldn't say if ${name} is already in it. Check it before you commit.`);
		plan.files.push({ name, text, current });
	}
	return plan;
}

/** All of them out of git before the first one is written. */
export async function prepareRestored({ root, tools }: CommandContext, files: RestoredFile[]) {
	const targets: Array<{ path: string; text: string }> = [];
	for (const { name, text } of files) {
		targets.push({ text, path: (await prepareSecretFile(appIn(root), name, tools)).path });
	}
	return targets;
}

export async function writeRestored(
	env: CommandIo["env"],
	targets: ReadonlyArray<{ path: string; text: string }>,
): Promise<void> {
	for (const { path, text } of targets) {
		await withFileLock(env, path, () => replaceFile(path, text, { encoding: BYTES, mode: 0o600 }));
	}
}
