import { createMediaRouter } from "@devultur/cloud/server";

/** Your Devultur project. Server only: it carries the API key. */
export const media = createMediaRouter({ apiKey: process.env.DEVULTUR_SECRET ?? "" });
