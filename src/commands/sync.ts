// `devultur sync <dir> --prefix <path> [--public] [--delete] [--cache …] [--dry-run] [--concurrency N]`

import { normalizeAssetPrefix, resolveCacheControl } from "@devultur/core";
import { stat } from "node:fs/promises";
import { parseArgs } from "node:util";
import { SECRET_NAME } from "../init/secret-file";
import { createSyncClient, type SyncClient } from "../sync/client";
import { runSync, type SyncOptions, type SyncSummary } from "../sync/run";
import type { Command, CommandIo } from "./types";

const DEFAULT_CONCURRENCY = 8;
const MAX_CONCURRENCY = 64;

export const SYNC_USAGE = `Usage: devultur sync <dir> --prefix <path> [options]

Uploads new and changed files from <dir> to asset/<path>/ (by sha256), so a second run with no changes uploads nothing.

Options:
  --prefix <path>       Destination inside the asset namespace (required), e.g. site/
  --public              Upload as public files (stable URL, no token). Default: private
  --delete              Delete remote files under the prefix that no longer exist locally
  --cache <value>       Cache-Control: immutable | revalidate | no-cache | a raw header
                        Default: the project's rule for the prefix, or a 60 s max-age
  --dry-run             Print what would change without uploading or deleting
  --concurrency <n>     Files in flight at once (default ${DEFAULT_CONCURRENCY})
  --include-dotfiles    Also sync files and folders whose name starts with a dot

Environment:
  DEVULTUR_SECRET       API key with media:read + media:write (+ media:delete for --delete)
                        DEVULTUR_API_KEY, its earlier name, wins when both are set
  DEVULTUR_API_URL      API base URL (default https://media.devultur.app)

Files listed in <dir>/.devulturignore (gitignore syntax) are skipped.`;

type ParsedSync = { options: SyncOptions } | { error: string };

/** argv → validated options. Pure: touches neither disk nor network. */
export function parseSyncArgs(args: string[]): ParsedSync {
	let parsed: ReturnType<typeof parseSyncArgv>;
	try {
		parsed = parseSyncArgv(args);
	} catch (error) {
		return { error: error instanceof Error ? error.message : String(error) };
	}
	const { values, positionals } = parsed;
	if (positionals.length !== 1) return { error: "Expected exactly one directory" };
	const prefix = normalizeAssetPrefix(values.prefix ?? "");
	if (!prefix) return { error: "--prefix is required: a relative path of [A-Za-z0-9._-] segments, e.g. site/" };
	const cacheControl = values.cache === undefined ? undefined : resolveCacheControl(values.cache);
	if (cacheControl === null) return { error: `Invalid --cache value: ${values.cache}` };
	const concurrency = Number(values.concurrency ?? DEFAULT_CONCURRENCY);
	if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > MAX_CONCURRENCY) {
		return { error: `--concurrency must be an integer between 1 and ${MAX_CONCURRENCY}` };
	}
	return {
		options: {
			directory: positionals[0] as string,
			prefix,
			visibility: values.public ? "public" : "private",
			shouldDelete: Boolean(values.delete),
			isDryRun: Boolean(values["dry-run"]),
			concurrency,
			...(cacheControl ? { cacheControl } : {}),
			includeDotfiles: Boolean(values["include-dotfiles"]),
		},
	};
}

function parseSyncArgv(args: string[]) {
	return parseArgs({
		args,
		allowPositionals: true,
		options: {
			prefix: { type: "string" },
			public: { type: "boolean" },
			delete: { type: "boolean" },
			cache: { type: "string" },
			"dry-run": { type: "boolean" },
			concurrency: { type: "string" },
			"include-dotfiles": { type: "boolean" },
		},
	});
}

function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	const units = ["KB", "MB", "GB", "TB"];
	let value = bytes / 1024;
	let unit = 0;
	while (value >= 1024 && unit < units.length - 1) {
		value /= 1024;
		unit += 1;
	}
	return `${value.toFixed(1)} ${units[unit]}`;
}

function printSummary(summary: SyncSummary, options: SyncOptions, io: CommandIo): void {
	const verb = options.isDryRun ? "would upload" : "uploaded";
	io.log(
		`${verb} ${options.isDryRun ? summary.plan.uploads.length : summary.uploaded}, unchanged ${summary.unchanged}, ` +
			`deleted ${summary.deleted}, ${formatBytes(summary.bytes)}`,
	);
	const orphanCount = summary.plan.orphans.length;
	if (orphanCount > 0 && !options.shouldDelete) {
		io.log(`${orphanCount} remote file(s) not on disk were kept (pass --delete to remove them)`);
	}
	if (orphanCount > 0 && options.shouldDelete && options.isDryRun) io.log(`would delete ${orphanCount} remote file(s)`);
	for (const failure of summary.failures) io.error(`failed ${failure.path}: ${failure.error}`);
}

async function isDirectory(path: string): Promise<boolean> {
	return (await stat(path).catch(() => null))?.isDirectory() ?? false;
}

/** Runs `sync` with a given client (the tests pass a fake one). */
export async function runSyncCommand(args: string[], io: CommandIo, client?: SyncClient): Promise<number> {
	const parsed = parseSyncArgs(args);
	if ("error" in parsed) {
		io.error(`${parsed.error}\n\n${SYNC_USAGE}`);
		return 2;
	}
	const { options } = parsed;
	if (!(await isDirectory(options.directory))) {
		io.error(`Not a directory: ${options.directory}`);
		return 2;
	}
	// `DEVULTUR_API_KEY` is the older name, and it wins: who already syncs with it may have the other one for their app.
	const apiKey = io.env.DEVULTUR_API_KEY || io.env[SECRET_NAME];
	if (!client && !apiKey) {
		io.error(`${SECRET_NAME} is not set`);
		return 2;
	}
	const syncClient = client ?? createSyncClient({ apiKey: apiKey as string, baseUrl: io.env.DEVULTUR_API_URL });
	io.log(`Syncing ${options.directory} → asset/${options.prefix} (${options.visibility})`);
	try {
		const summary = await runSync(syncClient, options, io.log);
		printSummary(summary, options, io);
		return summary.failures.length > 0 ? 1 : 0;
	} catch (error) {
		io.error(`sync failed: ${error instanceof Error ? error.message : String(error)}`);
		return 1;
	}
}

export const syncCommand: Command = {
	name: "sync",
	summary: "Upload a directory's new and changed files to a prefix (idempotent, for CI)",
	usage: SYNC_USAGE,
	run: (args, io) => runSyncCommand(args, io),
};
