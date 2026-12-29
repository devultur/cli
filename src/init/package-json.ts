// The app's `package.json` and the ones of its installed dependencies.
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export interface PackageJson {
	name?: string;
	version?: string;
	packageManager?: string;
	dependencies?: Record<string, string>;
	devDependencies?: Record<string, string>;
}

export type Version = readonly [major: number, minor: number];

/** The one of a folder, or `null` if there isn't a readable one. */
export async function readPackageJson(folder: string): Promise<PackageJson | null> {
	try {
		const text = await readFile(join(folder, "package.json"), "utf8");
		// Some editors of Windows start the file with that mark, which JSON doesn't accept.
		return JSON.parse(text.replace(/^\uFEFF/, "")) as PackageJson;
	} catch {
		return null;
	}
}

/** `root` and the folders that contain it, up to its repository's root: the app may be part of a monorepo. */
export function foldersUpFrom(root: string): string[] {
	const folders = [root];
	for (let folder = root; !existsSync(join(folder, ".git")) && folder !== dirname(folder); ) {
		folder = dirname(folder);
		folders.push(folder);
	}
	return folders;
}

function parseVersion(text: string): Version | null {
	const [, major, minor = "0"] = /(\d+)(?:\.(\d+))?/.exec(text) ?? [];
	return major === undefined ? null : [Number(major), Number(minor)];
}

/** A dependency's installed version; if it isn't installed, the lowest one the app asks for. `null`: unknown (`latest`…). */
export async function versionOf(root: string, name: string, declared = ""): Promise<Version | null> {
	for (const folder of foldersUpFrom(root)) {
		const installed = await readPackageJson(join(folder, "node_modules", name));
		if (installed?.version) return parseVersion(installed.version);
	}
	return parseVersion(declared);
}

/** Is it older than `oldest`? An unknown version is taken as good. */
export function isOlderThan(oldest: Version, version: Version | null): boolean {
	if (!version) return false;
	return version[0] === oldest[0] ? version[1] < oldest[1] : version[0] < oldest[0];
}
