import { fileURLToPath } from "node:url";

/** The package's `templates/`. This file and the build (`dist/cli.js`) are one level below the root: the path is the same. */
export const TEMPLATES_DIR = fileURLToPath(new URL("../templates", import.meta.url));
