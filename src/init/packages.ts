// Installing packages and running binaries with the app's package manager.
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { AppProject, PackageManager } from "./project";

/** Convex's component, with the installer that adds it to `convex/`. */
export const COMPONENT_PACKAGE = "@devultur/convex";

const ADD: Record<PackageManager, string> = { pnpm: "add", npm: "install", yarn: "add", bun: "add" };
/** Nothing of its own on stdout: the binary answers there. */
const EXEC: Record<PackageManager, string[]> = {
	pnpm: ["pnpm", "exec"],
	npm: ["npx", "--no-install"],
	// Without `--binaries-only`, it runs the app's script with the same name, like `"convex": "convex dev"`.
	yarn: ["yarn", "run", "--silent", "--binaries-only"],
	bun: ["bunx", "--no-install"],
};

/** The packages the app needs and doesn't have yet. */
export function missingPackages({ dependencies, hasConvex, hasReact }: AppProject): string[] {
	// Convex's component talks to the service on its own: it doesn't need the server SDK.
	const needed = [hasConvex ? COMPONENT_PACKAGE : "@devultur/cloud", ...(hasReact ? ["@devultur/react"] : [])];
	return needed.filter((name) => !dependencies.has(name));
}

export function installCommand({ packageManager, root }: AppProject, packages: readonly string[]): string[] {
	// pnpm doesn't install in a workspace's root unless asked to.
	const isWorkspaceRoot = packageManager === "pnpm" && existsSync(join(root, "pnpm-workspace.yaml"));
	return [packageManager, ADD[packageManager], ...(isWorkspaceRoot ? ["--workspace-root"] : []), ...packages];
}

/** A binary installed in the app. */
export function execCommand({ packageManager, isYarnClassic }: AppProject, ...command: string[]): string[] {
	if (!isYarnClassic) return [...EXEC[packageManager], ...command];
	// On Windows they are `.cmd`, and `yarn exec` only finds programs: `cmd` does run them.
	const [program = "", ...args] = process.platform === "win32" ? ["cmd", "/d", "/c", ...command] : command;
	return ["yarn", "exec", "--silent", program, ...(args.length > 0 ? ["--", ...args] : [])];
}
