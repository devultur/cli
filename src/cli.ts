#!/usr/bin/env node
// Entrypoint of the `devultur` binary.
import { createRequire } from "node:module";
import { main } from "./main";

const { version } = createRequire(import.meta.url)("../package.json") as { version: string };

const exitCode = await main(
	process.argv.slice(2),
	{ env: process.env, log: (line) => console.log(line), error: (line) => console.error(line), version },
	version,
);
// `process.exit` would cut what a pipe hasn't received yet.
process.stdout.on("error", () => process.exit(exitCode));
process.stdout.write("", () => process.exit(exitCode));
