import { createFileRoute } from "@tanstack/react-router";
import { media } from "../../../lib/media";

/** Who can upload. Check your own session here before you deploy: until then it only works in development. */
async function canUpload(_request: Request): Promise<boolean> {
	return process.env.NODE_ENV === "development";
}

/** Returns a presigned URL. The browser sends the file straight to Devultur, not through your server. */
async function createUploadUrl(request: Request): Promise<Response> {
	if (!(await canUpload(request))) return Response.json({ error: "You can't upload files" }, { status: 403 });
	const { filename, type } = (await request.json()) as { filename: string; type: string };
	return Response.json(await media.createUploadUrl({ filename, contentType: type }));
}

export const Route = createFileRoute("/api/media/upload")({
	server: { handlers: { POST: ({ request }) => createUploadUrl(request) } },
});
