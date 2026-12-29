// What `sync` asks Devultur for, behind a small interface (the tests replace it with a fake). The real one uses the
// SDK: paginated listing (`client.assets`), `uploadLargeFile` (single PUT or multipart depending on the size, sha256
// declared and per part) with `overwrite`, and deletion by key.
import { createManagedClient } from "@devultur/cloud";
import type { AssetEntry, Visibility } from "@devultur/core";
import { uploadLargeFile } from "@devultur/cloud/node";

export interface UploadInput {
	absolutePath: string;
	assetPath: string;
	sha256: string;
	contentType: string;
	visibility: Visibility;
	cacheControl?: string;
}

export interface SyncClient {
	listAssets(prefix: string, visibility: Visibility): AsyncIterable<AssetEntry>;
	upload(input: UploadInput): Promise<void>;
	deleteAsset(key: string): Promise<void>;
}

export interface ClientConfig {
	apiKey: string;
	baseUrl?: string;
}

const MAX_ATTEMPTS = 5;
const DEFAULT_WAIT_SECONDS = 10;

const sleep = (seconds: number) => new Promise((resolve) => setTimeout(resolve, seconds * 1000));

/** Repeats what the server held back for its rate (429) after the wait it asks for: normal with many files in flight. */
export async function withinRateLimit<T>(request: () => Promise<T>, attempt = 1): Promise<T> {
	try {
		return await request();
	} catch (error) {
		const { status, details } = error as { status?: number; details?: { retryAfterSeconds?: number } };
		if (status !== 429 || attempt === MAX_ATTEMPTS) throw error;
		await sleep(Number(details?.retryAfterSeconds) || DEFAULT_WAIT_SECONDS);
		return withinRateLimit(request, attempt + 1);
	}
}

function splitAssetPath(assetPath: string): { prefix: string; name: string } {
	const separator = assetPath.lastIndexOf("/");
	return { prefix: assetPath.slice(0, separator + 1), name: assetPath.slice(separator + 1) };
}

export function createSyncClient(config: ClientConfig): SyncClient {
	const client = createManagedClient(config.apiKey, config.baseUrl);
	return {
		async *listAssets(prefix, visibility) {
			let cursor: string | undefined;
			do {
				const page = await withinRateLimit(() => client.assets.list({ prefix, visibility, cursor }));
				yield* page.objects;
				cursor = page.cursor ?? undefined;
			} while (cursor);
		},
		async upload(input) {
			const { prefix, name } = splitAssetPath(input.assetPath);
			const options = {
				prefix,
				name,
				credential: config.apiKey,
				baseUrl: config.baseUrl,
				contentType: input.contentType,
				sha256: input.sha256,
				overwrite: true,
				visibility: input.visibility,
				cacheControl: input.cacheControl,
			};
			await withinRateLimit(() => uploadLargeFile(input.absolutePath, options));
		},
		deleteAsset: (key) => withinRateLimit(() => client.files.delete(key)),
	};
}
