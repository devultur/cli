// Walks the directory to sync: regular files, relative paths with `/`, without dotfiles (unless asked for) and
// without what a `.devulturignore` (.gitignore syntax) in the root excludes.
import { readdir, readFile, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import ignore, { type Ignore } from "ignore";

export const IGNORE_FILE = ".devulturignore";

export interface LocalFile {
	/** Path relative to the directory, with `/` (`css/app.css`). */
	relativePath: string;
	absolutePath: string;
	size: number;
}

export interface WalkOptions {
	includeDotfiles?: boolean;
}

async function loadIgnoreRules(root: string): Promise<Ignore> {
	const rules = ignore();
	const content = await readFile(join(root, IGNORE_FILE), "utf8").catch(() => null);
	if (content) rules.add(content);
	return rules;
}

const toPosix = (path: string) => path.split(sep).join("/");

function isHidden(name: string, options: WalkOptions): boolean {
	return !options.includeDotfiles && name.startsWith(".");
}

/** Files to sync, sorted by path. */
export async function walkDirectory(root: string, options: WalkOptions = {}): Promise<LocalFile[]> {
	const rules = await loadIgnoreRules(root);
	const files: LocalFile[] = [];
	const pending = [root];
	while (pending.length > 0) {
		const directory = pending.pop() as string;
		for (const entry of await readdir(directory, { withFileTypes: true })) {
			if (isHidden(entry.name, options) || entry.name === IGNORE_FILE) continue;
			const absolutePath = join(directory, entry.name);
			const relativePath = toPosix(relative(root, absolutePath));
			if (entry.isDirectory()) {
				if (!rules.ignores(`${relativePath}/`)) pending.push(absolutePath);
				continue;
			}
			if (!entry.isFile() || rules.ignores(relativePath)) continue;
			files.push({ relativePath, absolutePath, size: (await stat(absolutePath)).size });
		}
	}
	return files.sort((a, b) => (a.relativePath < b.relativePath ? -1 : 1));
}
