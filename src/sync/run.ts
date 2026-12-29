// `devultur sync`: disk → hash → remote listing → plan → uploads (with overwrite) and, with `--delete`, deletion of what
// is no longer on disk. Idempotent: a second run without changes uploads nothing. The server purges the edge when it
// replaces or deletes (there is no need to ask for it here).
import { type AssetEntry, normalizeAssetPath, type Visibility } from "@devultur/core";
import type { SyncClient } from "./client";
import { contentTypeOf, sha256OfFile } from "./files";
import { type HashedFile, type PlannedUpload, planSync, type SyncPlan } from "./plan";
import { type LocalFile, walkDirectory } from "./walk";

export interface SyncOptions {
	directory: string;
	/** Normalized prefix inside `asset/` (`site/`). */
	prefix: string;
	visibility: Visibility;
	shouldDelete: boolean;
	isDryRun: boolean;
	concurrency: number;
	/** Normalized `Cache-Control` (`--cache`). Absent → the server's (the project's rule or the default). */
	cacheControl?: string;
	includeDotfiles?: boolean;
}

export interface SyncFailure {
	path: string;
	error: string;
}

export interface SyncSummary {
	uploaded: number;
	unchanged: number;
	deleted: number;
	/** Bytes uploaded (or that would be, with `--dry-run`). */
	bytes: number;
	failures: SyncFailure[];
	plan: SyncPlan;
}

export type Log = (line: string) => void;

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Runs `task` on each item with at most `limit` in flight; never throws (failures come back in the list). */
async function forEachLimited<T>(items: T[], limit: number, task: (item: T) => Promise<void>): Promise<void> {
	let next = 0;
	const worker = async () => {
		while (next < items.length) {
			const item = items[next++] as T;
			await task(item);
		}
	};
	await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
}

async function hashFiles(files: LocalFile[], options: SyncOptions, failures: SyncFailure[]): Promise<HashedFile[]> {
	const hashed: HashedFile[] = [];
	await forEachLimited(files, options.concurrency, async (file) => {
		const assetPath = normalizeAssetPath(`${options.prefix}${file.relativePath}`);
		if (!assetPath) {
			failures.push({ path: file.relativePath, error: "unsupported path: only [A-Za-z0-9._-] segments are allowed" });
			return;
		}
		hashed.push({ ...file, assetPath, sha256: await sha256OfFile(file.absolutePath) });
	});
	return hashed;
}

async function listRemote(client: SyncClient, options: SyncOptions): Promise<AssetEntry[]> {
	const entries: AssetEntry[] = [];
	for await (const entry of client.listAssets(options.prefix, options.visibility)) entries.push(entry);
	return entries;
}

async function uploadAll(client: SyncClient, uploads: PlannedUpload[], options: SyncOptions, log: Log) {
	const failures: SyncFailure[] = [];
	let uploaded = 0;
	let bytes = 0;
	await forEachLimited(uploads, options.concurrency, async ({ file, reason }) => {
		try {
			await client.upload({
				absolutePath: file.absolutePath,
				assetPath: file.assetPath,
				sha256: file.sha256,
				contentType: contentTypeOf(file.relativePath),
				visibility: options.visibility,
				cacheControl: options.cacheControl,
			});
			uploaded += 1;
			bytes += file.size;
			log(`  uploaded ${file.assetPath} (${reason})`);
		} catch (error) {
			failures.push({ path: file.assetPath, error: errorMessage(error) });
		}
	});
	return { uploaded, bytes, failures };
}

async function deleteAll(client: SyncClient, orphans: AssetEntry[], options: SyncOptions, log: Log) {
	const failures: SyncFailure[] = [];
	let deleted = 0;
	await forEachLimited(orphans, options.concurrency, async (entry) => {
		try {
			await client.deleteAsset(entry.key);
			deleted += 1;
			log(`  deleted ${entry.path}`);
		} catch (error) {
			failures.push({ path: entry.path, error: errorMessage(error) });
		}
	});
	return { deleted, failures };
}

export async function runSync(client: SyncClient, options: SyncOptions, log: Log): Promise<SyncSummary> {
	const failures: SyncFailure[] = [];
	const files = await walkDirectory(options.directory, { includeDotfiles: options.includeDotfiles });
	const hashed = await hashFiles(files, options, failures);
	const plan = planSync(hashed, await listRemote(client, options), { cacheControl: options.cacheControl });
	const base = { unchanged: plan.unchanged.length, plan };

	if (options.isDryRun) {
		for (const { file, reason } of plan.uploads) log(`  would upload ${file.assetPath} (${reason})`);
		if (options.shouldDelete) for (const entry of plan.orphans) log(`  would delete ${entry.path}`);
		const bytes = plan.uploads.reduce((total, upload) => total + upload.file.size, 0);
		return { ...base, uploaded: 0, deleted: 0, bytes, failures };
	}

	const uploads = await uploadAll(client, plan.uploads, options, log);
	const deletes = options.shouldDelete
		? await deleteAll(client, plan.orphans, options, log)
		: { deleted: 0, failures: [] };
	return {
		...base,
		uploaded: uploads.uploaded,
		bytes: uploads.bytes,
		deleted: deletes.deleted,
		failures: [...failures, ...uploads.failures, ...deletes.failures],
	};
}
