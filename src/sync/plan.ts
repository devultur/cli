// Diff between the disk and the remote listing. Pure: decides what to upload, what stays the same and what to delete.
import type { AssetEntry } from "@devultur/core";

export interface HashedFile {
	relativePath: string;
	absolutePath: string;
	size: number;
	sha256: string;
	/** Path inside `asset/` (`{prefix}{relativePath}`). */
	assetPath: string;
}

export type UploadReason = "new" | "changed" | "cache-control";

export interface PlannedUpload {
	file: HashedFile;
	reason: UploadReason;
}

export interface SyncPlan {
	uploads: PlannedUpload[];
	unchanged: HashedFile[];
	/** Remote files that aren't on disk (only deleted with `--delete`). */
	orphans: AssetEntry[];
}

export interface PlanOptions {
	/** Normalized `Cache-Control` asked for with `--cache`: a remote file with another value is uploaded again. */
	cacheControl?: string;
}

function uploadReason(file: HashedFile, remote: AssetEntry | undefined, options: PlanOptions): UploadReason | null {
	if (!remote) return "new";
	if (remote.sha256 !== file.sha256 || remote.size !== file.size) return "changed";
	if (options.cacheControl && remote.cacheControl !== options.cacheControl) return "cache-control";
	return null;
}

export function planSync(local: HashedFile[], remote: AssetEntry[], options: PlanOptions = {}): SyncPlan {
	const remoteByPath = new Map(remote.map((entry) => [entry.path, entry]));
	const localPaths = new Set(local.map((file) => file.assetPath));
	const plan: SyncPlan = { uploads: [], unchanged: [], orphans: [] };
	for (const file of local) {
		const reason = uploadReason(file, remoteByPath.get(file.assetPath), options);
		if (reason) plan.uploads.push({ file, reason });
		else plan.unchanged.push(file);
	}
	plan.orphans = remote.filter((entry) => !localPaths.has(entry.path));
	return plan;
}
