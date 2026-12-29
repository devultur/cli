// What `init` copies into an app, run: the page asks for a URL, the route decides and Devultur signs it.
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TEMPLATES_DIR } from "./templates-dir";

const INTENT = { id: "a", key: "public/image/a/photo.png", uploadUrl: "/v1/upload/public/image/a/photo.png?token=t" };

type Handler = (request: Request) => Promise<Response>;
type GetUploadUrl = (file: File, options: { signal: AbortSignal }) => Promise<unknown>;
interface Element {
	props: { children?: Element[]; getUploadUrl?: GetUploadUrl };
}

const load = (path: string) => import(/* @vite-ignore */ join(TEMPLATES_DIR, path));

const EXAMPLES = [
	{
		framework: "Next.js",
		handler: async (): Promise<Handler> => (await load("next/app/api/media/upload/route.ts")).POST,
		page: async (): Promise<() => Element> => (await load("next/app/devultur/page.tsx")).default,
	},
	{
		framework: "TanStack Start",
		async handler(): Promise<Handler> {
			const { Route } = await load("tanstack-start/routes/api/media/upload.ts");
			return (request) => Route.options.server.handlers.POST({ request });
		},
		page: async (): Promise<() => Element> =>
			(await load("tanstack-start/routes/devultur.tsx")).Route.options.component,
	},
];

beforeEach(() => {
	vi.resetModules();
	vi.stubEnv("DEVULTUR_SECRET", "dvt_test_the-key");
	// The page is called without mounting it: only what it passes to `UploadZone` matters.
	vi.doMock("react", async (importOriginal) => ({
		...(await importOriginal<object>()),
		useState: (initial: unknown) => [initial, () => {}],
	}));
});
afterEach(() => {
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
	vi.doUnmock("react");
});

describe.each(EXAMPLES)("the example of $framework", ({ handler, page }) => {
	/** Uploads a file from the page. `asked`: what the route asked Devultur for. */
	async function uploadFromThePage(file: File) {
		const [post, Page] = [await handler(), await page()];
		const asked: Array<{ authorization: string | null; body: unknown }> = [];
		vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
			if (input === "/api/media/upload") return post(new Request("https://app.test/api/media/upload", init));
			const request = new Request(input, init);
			asked.push({ authorization: request.headers.get("Authorization"), body: await request.json() });
			return Response.json(INTENT);
		});
		const zone = Page().props.children?.find(({ props }) => props?.getUploadUrl);
		const answer = zone?.props.getUploadUrl?.(file, { signal: new AbortController().signal });
		return { answer, asked };
	}

	it("uploads in development, with the name and the type of the file", async () => {
		vi.stubEnv("NODE_ENV", "development");
		const { answer, asked } = await uploadFromThePage(new File(["x"], "photo.png", { type: "image/png" }));
		const url = expect.stringMatching(/^https:.*\/photo\.png\?token=t$/);
		expect(await answer).toEqual({ id: INTENT.id, key: INTENT.key, url });
		const body = expect.objectContaining({ filename: "photo.png", contentType: "image/png" });
		expect(asked).toEqual([{ authorization: "Bearer dvt_test_the-key", body }]);
		const unknown = await uploadFromThePage(new File(["x"], "notes.xyz"));
		await unknown.answer;
		expect(unknown.asked[0]?.body).toMatchObject({ contentType: "application/octet-stream" });
	});

	it("lets nobody upload in production until the app decides who can", async () => {
		vi.stubEnv("NODE_ENV", "production");
		const { answer, asked } = await uploadFromThePage(new File(["x"], "photo.png", { type: "image/png" }));
		await expect(answer).rejects.toThrow("This file can't be uploaded");
		expect(asked).toEqual([]);
	});
});
