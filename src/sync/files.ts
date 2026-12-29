// What the CLI needs to know about a local file before uploading it: its sha256 (streamed, bounded memory) and its
// content type by extension (no dependencies: the types of a static site).
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";

export async function sha256OfFile(filePath: string): Promise<string> {
	const hash = createHash("sha256");
	for await (const chunk of createReadStream(filePath)) hash.update(chunk as Buffer);
	return hash.digest("hex");
}

const CONTENT_TYPES: Record<string, string> = {
	html: "text/html; charset=utf-8",
	htm: "text/html; charset=utf-8",
	css: "text/css; charset=utf-8",
	js: "text/javascript; charset=utf-8",
	mjs: "text/javascript; charset=utf-8",
	json: "application/json",
	map: "application/json",
	webmanifest: "application/manifest+json",
	xml: "application/xml",
	txt: "text/plain; charset=utf-8",
	csv: "text/csv; charset=utf-8",
	svg: "image/svg+xml",
	png: "image/png",
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	gif: "image/gif",
	webp: "image/webp",
	avif: "image/avif",
	ico: "image/x-icon",
	woff: "font/woff",
	woff2: "font/woff2",
	ttf: "font/ttf",
	otf: "font/otf",
	mp4: "video/mp4",
	webm: "video/webm",
	mov: "video/quicktime",
	mp3: "audio/mpeg",
	wav: "audio/wav",
	pdf: "application/pdf",
	zip: "application/zip",
	wasm: "application/wasm",
};

/** Content type by extension; unknown → `application/octet-stream`. */
export function contentTypeOf(path: string): string {
	const extension = path.split(".").pop()?.toLowerCase() ?? "";
	return CONTENT_TYPES[extension] ?? "application/octet-stream";
}
