// Which app is in the folder: its framework, its package manager and where its code goes.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { readBytes } from "./env-file";
import { foldersUpFrom, isOlderThan, type PackageJson, readPackageJson, type Version, versionOf } from "./package-json";

/** The frameworks that have example files. Their value is the folder in `templates/`. */
export const Framework = { NEXT: "next", TANSTACK_START: "tanstack-start" } as const;
export type Framework = (typeof Framework)[keyof typeof Framework];

export const FRAMEWORK_NAMES: Record<Framework, string> = {
	[Framework.NEXT]: "Next.js",
	[Framework.TANSTACK_START]: "TanStack Start",
};

/** `@devultur/react` isn't installed with an older one. */
const OLDEST_REACT: Version = [19, 0];
/** Since 1.132 `createFileRoute` has server routes, but its first versions don't read the key from `.env.local`. */
const OLDEST_START: Version = [1, 133];

const LOCKFILES = {
	"pnpm-lock.yaml": "pnpm",
	"yarn.lock": "yarn",
	"bun.lock": "bun",
	"bun.lockb": "bun",
	"package-lock.json": "npm",
} as const;
export type PackageManager = (typeof LOCKFILES)[keyof typeof LOCKFILES];

export interface AppProject {
	root: string;
	name: string;
	packageManager: PackageManager;
	/** Yarn 1 doesn't run binaries with the same command as the ones that followed. */
	isYarnClassic: boolean;
	/** `null`: there is no example for this app (another framework, Pages Router, or no TypeScript). */
	framework: Framework | null;
	/** Why its framework's example doesn't work for this app. */
	exampleBlocker: string | null;
	/** The code's folder relative to `root`: `src`, or empty if it is in the root. */
	sourceDir: "" | "src";
	/** It uses a React that `@devultur/react` works with. */
	hasReact: boolean;
	/** A `convex/` folder and its package: Convex's component handles the media. */
	hasConvex: boolean;
	dependencies: ReadonlySet<string>;
}

const isPackageManager = (name: string): name is PackageManager => Object.values<string>(LOCKFILES).includes(name);

function lockfileManager(root: string): PackageManager | null {
	for (const folder of foldersUpFrom(root)) {
		for (const [lockfile, manager] of Object.entries(LOCKFILES)) {
			if (existsSync(join(folder, lockfile))) return manager;
		}
	}
	return null;
}

/** Its lockfile says it. If the app doesn't have one yet, the version it asks for or the one that ran this command. */
async function usesYarnClassic(root: string, { packageManager }: PackageJson, userAgent = ""): Promise<boolean> {
	const lockfiles = await Promise.all(foldersUpFrom(root).map((folder) => readBytes(join(folder, "yarn.lock"))));
	const lockfile = lockfiles.find((text) => text !== "");
	return lockfile ? lockfile.includes("# yarn lockfile v1") : /^yarn[@/]1\./.test(packageManager ?? userAgent);
}

function packageManagerOf(root: string, packageJson: PackageJson, userAgent = ""): PackageManager {
	const candidates = [packageJson.packageManager?.split("@")[0], lockfileManager(root), userAgent.split("/")[0]];
	return candidates.find((name): name is PackageManager => Boolean(name) && isPackageManager(name as string)) ?? "npm";
}

type ExamplePlace = Pick<AppProject, "framework" | "exampleBlocker" | "sourceDir">;

/** Without the routes folder, the example would be where nobody serves it. */
const NO_EXAMPLE: ExamplePlace = { framework: null, exampleBlocker: null, sourceDir: "" };

/** How each one puts the app under another path. In Vite, `base: "/"` is the same as not setting it. */
const BASE_PATH = { "next.config": /\bbasePath\b/, "vite.config": /\bbasepath\b|\bbase\s*:(?!\s*(["'`])\/\1)/ };

const withoutComments = (code: string) => code.replace(/\/\*[\s\S]*?\*\/|(?:^|\s)\/\/.*$/gm, "");
/** One may be called `base`. */
const withoutAliases = (code: string) => code.replace(/\balias\s*:\s*\{[^}]*\}/g, "");

/** With the app under another path, the example's URLs would answer 404. */
async function basePathBlocker(root: string, config: keyof typeof BASE_PATH): Promise<string | null> {
	for (const extension of ["ts", "mts", "js", "mjs", "cjs"]) {
		const file = `${config}.${extension}`;
		const code = withoutAliases(withoutComments(await readBytes(join(root, file))));
		if (BASE_PATH[config].test(code)) return `its URLs don't have the base path of ${file}`;
	}
	return null;
}

async function nextPlace(root: string): Promise<ExamplePlace> {
	// Next doesn't look at `src/` if the root has `app/` or `pages/`.
	const sourceDir = ["app", "pages"].some((folder) => existsSync(join(root, folder))) ? "" : "src";
	const appDir = join(root, sourceDir, "app");
	if (!existsSync(appDir)) return NO_EXAMPLE;
	// A page outside the app's layouts (`app/[locale]/layout.tsx`) doesn't compile.
	const hasRootLayout = ["tsx", "ts", "jsx", "js"].some((extension) => existsSync(join(appDir, `layout.${extension}`)));
	const exampleBlocker = hasRootLayout
		? await basePathBlocker(root, "next.config")
		: `${join(sourceDir, "app")} has no root layout`;
	return { framework: Framework.NEXT, sourceDir, exampleBlocker };
}

async function startPlace(root: string, version: Version | null): Promise<ExamplePlace> {
	const sourceDir = (["src", ""] as const).find((source) => existsSync(join(root, source, "routes")));
	if (sourceDir === undefined) return NO_EXAMPLE;
	const exampleBlocker = isOlderThan(OLDEST_START, version)
		? `it needs TanStack Start ${OLDEST_START.join(".")} or newer`
		: await basePathBlocker(root, "vite.config");
	return { framework: Framework.TANSTACK_START, sourceDir, exampleBlocker };
}

async function examplePlace(root: string, dependencies: Record<string, string>): Promise<ExamplePlace> {
	if (!existsSync(join(root, "tsconfig.json"))) return NO_EXAMPLE;
	if ("next" in dependencies) return nextPlace(root);
	const start = dependencies["@tanstack/react-start"];
	return start === undefined ? NO_EXAMPLE : startPlace(root, await versionOf(root, "@tanstack/react-start", start));
}

/** The app in `root`, or `null` if there is no readable `package.json`. */
export async function detectProject(root: string, userAgent?: string): Promise<AppProject | null> {
	const packageJson = await readPackageJson(root);
	if (!packageJson) return null;
	const dependencies = { ...packageJson.devDependencies, ...packageJson.dependencies };
	const hasOldReact = isOlderThan(OLDEST_REACT, await versionOf(root, "react", dependencies.react));
	const place = await examplePlace(root, dependencies);
	const packageManager = packageManagerOf(root, packageJson, userAgent);
	return {
		root,
		name: packageJson.name ?? "this app",
		packageManager,
		isYarnClassic: packageManager === "yarn" && (await usesYarnClassic(root, packageJson, userAgent)),
		...place,
		exampleBlocker: hasOldReact ? `it needs React ${OLDEST_REACT[0]}` : place.exampleBlocker,
		hasReact: "react" in dependencies && !("react-native" in dependencies) && !hasOldReact,
		hasConvex: "convex" in dependencies && existsSync(join(root, "convex")),
		dependencies: new Set(Object.keys(dependencies)),
	};
}
