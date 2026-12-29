// Support for the CLI tests: a temporary directory and a fake in-memory Devultur (listing + uploads + deletions).

import type { AssetEntry, Visibility } from "@devultur/core";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { onTestFinished } from "vitest";
import type { CommandIo } from "./commands/types";
import type { SyncClient, UploadInput } from "./sync/client";

/** A folder with those files, deleted when the test ends. */
export async function tempTree(files: Record<string, string>): Promise<string> {
	const root = await mkdtemp(join(tmpdir(), "devultur-cli-"));
	onTestFinished(() => rm(root, { recursive: true, force: true }));
	for (const [path, content] of Object.entries(files)) {
		await mkdir(dirname(join(root, path)), { recursive: true });
		await writeFile(join(root, path), content);
	}
	return root;
}

export function fakeDevultur(options: { failingPaths?: string[] } = {}) {
	const remote = new Map<string, AssetEntry>();
	const uploads: UploadInput[] = [];
	const deletes: string[] = [];
	const failing = new Set(options.failingPaths ?? []);

	const seed = (path: string, sha256: string, size: number, visibility: Visibility = "public") => {
		const key = `${visibility}/asset/${path}`;
		remote.set(key, {
			key,
			path,
			size,
			etag: '"e"',
			sha256,
			sha256Verified: true,
			uploaded: new Date(0).toISOString(),
			cacheControl: null,
			visibility,
		});
	};

	const client: SyncClient = {
		async *listAssets(prefix, visibility) {
			for (const entry of remote.values()) {
				if (entry.visibility === visibility && entry.path.startsWith(prefix)) yield entry;
			}
		},
		async upload(input) {
			if (failing.has(input.assetPath)) throw new Error("worker said no");
			uploads.push(input);
			const { size } = await stat(input.absolutePath);
			seed(input.assetPath, input.sha256, size, input.visibility);
			const entry = remote.get(`${input.visibility}/asset/${input.assetPath}`);
			if (entry && input.cacheControl) entry.cacheControl = input.cacheControl;
		},
		async deleteAsset(key) {
			deletes.push(key);
			remote.delete(key);
		},
	};
	return { client, remote, uploads, deletes, seed };
}

export function captureIo(env: Record<string, string | undefined> = {}) {
	const lines: string[] = [];
	const errors: string[] = [];
	const io: CommandIo = { env, log: (line) => void lines.push(line), error: (line) => void errors.push(line) };
	return { io, lines, errors };
}
