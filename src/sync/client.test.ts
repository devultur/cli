import { MULTIPART_THRESHOLD_BYTES, SHA256_HEADER } from "@devultur/core";
import { truncate, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tempTree } from "../test-support";
import { createSyncClient } from "./client";

// The real client of `sync` on top of the SDK, with a fake `fetch`: paginated listing, upload with overwrite (multipart above
// the threshold of the single PUT, with the sha256 already computed) and deletion by key.

const BASE = "https://media.test";
const SHA = "a".repeat(64);

interface Call {
	method: string;
	url: string;
	body: unknown;
	headers: Record<string, string>;
}

function stubWorker() {
	const calls: Call[] = [];
	vi.stubGlobal(
		"fetch",
		vi.fn(async (input: string, init: RequestInit = {}) => {
			const method = init.method ?? "GET";
			const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
			calls.push({ method, url: input, body, headers: (init.headers ?? {}) as Record<string, string> });
			const url = new URL(input);
			if (url.pathname === "/v1/assets") {
				const isSecondPage = url.searchParams.get("cursor") === "public:next";
				return Response.json({
					objects: [{ key: `public/asset/site/${isSecondPage ? "b" : "a"}.css`, path: "x" }],
					cursor: isSecondPage ? null : "public:next",
				});
			}
			if (url.pathname === "/v1/upload") {
				return Response.json({
					key: `public/asset/${body.path}`,
					uploadUrl: `/v1/upload/public/asset/${body.path}?u=pendingIdpendingIdpend`,
				});
			}
			if (url.searchParams.get("multipart") === "create") {
				return Response.json({ uploadId: "up-1", partSize: 16 * 1024 * 1024, partCount: 6 });
			}
			if (url.searchParams.has("partNumber")) {
				return Response.json({ partNumber: Number(url.searchParams.get("partNumber")), etag: "e" });
			}
			if (url.searchParams.get("multipart") === "complete") return Response.json({ key: "k", size: 1, sha256: SHA });
			if (method === "PUT") return Response.json({ key: "k", size: 1, sha256: SHA, sha256Verified: true });
			return new Response(null, { status: 204 });
		}),
	);
	return calls;
}

afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

const client = () => createSyncClient({ apiKey: "dvt_live_x", baseUrl: BASE });

describe("createSyncClient", () => {
	it("walks every page of the listing for the prefix and visibility", async () => {
		const calls = stubWorker();
		const keys: string[] = [];
		for await (const entry of client().listAssets("site/", "public")) keys.push(entry.key);
		expect(keys).toEqual(["public/asset/site/a.css", "public/asset/site/b.css"]);
		expect(calls[0]?.url).toBe(`${BASE}/v1/assets?prefix=site%2F&visibility=public`);
	});

	it("uploads a small file with one PUT, overwrite and the precomputed sha256", async () => {
		const calls = stubWorker();
		const dir = await tempTree({ "app.css": "body{}" });
		await client().upload({
			absolutePath: join(dir, "app.css"),
			assetPath: "site/css/app.css",
			sha256: SHA,
			contentType: "text/css; charset=utf-8",
			visibility: "public",
			cacheControl: "public, max-age=60",
		});
		expect(calls[0]?.body).toMatchObject({
			path: "site/css/app.css",
			overwrite: true,
			sha256: SHA,
			visibility: "public",
			cacheControl: "public, max-age=60",
		});
		expect(calls[1]).toMatchObject({
			method: "PUT",
			url: `${BASE}/v1/upload/public/asset/site/css/app.css?u=pendingIdpendingIdpend`,
		});
		expect(calls[1]?.headers[SHA256_HEADER]).toBe(SHA);
	});

	it("goes multipart above the single-PUT threshold", async () => {
		const calls = stubWorker();
		const dir = await tempTree({});
		const bigFile = join(dir, "intro.mp4");
		await writeFile(bigFile, "");
		await truncate(bigFile, MULTIPART_THRESHOLD_BYTES + 1);
		await client().upload({
			absolutePath: bigFile,
			assetPath: "site/video/intro.mp4",
			sha256: SHA,
			contentType: "video/mp4",
			visibility: "public",
		});
		const urls = calls.map((call) => new URL(call.url));
		expect(urls.some((url) => url.searchParams.get("multipart") === "create")).toBe(true);
		expect(urls.filter((url) => url.searchParams.has("partNumber"))).toHaveLength(6);
		expect(urls.some((url) => url.searchParams.get("multipart") === "complete")).toBe(true);
		expect(calls.some((call) => call.method === "PUT" && !new URL(call.url).searchParams.has("partNumber"))).toBe(
			false,
		);
	});

	it("deletes by key", async () => {
		const calls = stubWorker();
		await client().deleteAsset("public/asset/site/old.css");
		expect(calls[0]).toMatchObject({ method: "DELETE", url: `${BASE}/v1/media/public/asset/site/old.css` });
	});
});

describe("over the API's rate limit", () => {
	const limited = () =>
		Response.json({ error: "Too many API requests", code: "rate_limited", retryAfterSeconds: 30 }, { status: 429 });

	it("waits as long as the API asks, then goes on", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout"] });
		const answers = [limited(), limited(), new Response(null, { status: 204 })];
		const fetch = vi.fn(async () => answers.shift() as Response);
		vi.stubGlobal("fetch", fetch);
		const deletion = client().deleteAsset("public/asset/site/old.css");
		await vi.advanceTimersByTimeAsync(29_999);
		expect(fetch).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(30_001);
		await deletion;
		expect(fetch).toHaveBeenCalledTimes(3);
	});

	it("waits to list and to upload too", async () => {
		const calls = stubWorker();
		const answer = globalThis.fetch;
		const seen = new Set<string>();
		vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
			const request = `${init?.method ?? "GET"} ${input}`;
			if (seen.has(request)) return answer(input, init);
			seen.add(request);
			return limited();
		});
		vi.useFakeTimers({ toFake: ["setTimeout"] });
		const list = async () => {
			const keys: string[] = [];
			for await (const entry of client().listAssets("site/", "public")) keys.push(entry.key);
			return keys;
		};
		const listing = list();
		await vi.advanceTimersByTimeAsync(60_000);
		expect(await listing).toEqual(["public/asset/site/a.css", "public/asset/site/b.css"]);

		const absolutePath = join(await tempTree({ "a.css": "a{}" }), "a.css");
		const file = { absolutePath, assetPath: "site/a.css", sha256: SHA, contentType: "text/css" };
		const upload = client().upload({ ...file, visibility: "public" });
		await vi.advanceTimersByTimeAsync(60_000);
		await upload;
		expect(calls.at(-1)?.method).toBe("PUT");
	});

	it("gives up after five attempts, and at once on any other error", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout"] });
		const failing = async (response: () => Response) => {
			const fetch = vi.fn(async () => response());
			vi.stubGlobal("fetch", fetch);
			const failure = client()
				.deleteAsset("public/asset/site/old.css")
				.catch((error) => error.status);
			await vi.advanceTimersByTimeAsync(120_000);
			return [await failure, fetch.mock.calls.length];
		};
		expect(await failing(limited)).toEqual([429, 5]);
		expect(await failing(() => Response.json({ error: "No" }, { status: 403 }))).toEqual([403, 1]);
	});
});
