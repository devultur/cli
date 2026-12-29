// The example files of each framework: the media router, the route that authorizes uploads and a page to try it.
// They are real code in `templates/` (typed and linted) and are copied as they are, except for the project's address.
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, parse, posix, sep } from "node:path";
import { TEMPLATES_DIR } from "../templates-dir";
import { type AppProject, Framework } from "./project";
import { takenRoute } from "./route-files";

export interface ExampleFile {
	/** Relative to the app, with `/`. */
	path: string;
	source: string;
}

export interface Example {
	/** The ones that are missing. */
	files: ExampleFile[];
	/** Why none is created. */
	blocker: string | null;
}

/** Where it is decided who can upload, by framework, relative to the code's folder. */
const UPLOAD_RULE: Record<Framework, string> = {
	[Framework.NEXT]: "app/api/media/upload/route.ts",
	[Framework.TANSTACK_START]: "routes/api/media/upload.ts",
};

// The default address doesn't know which project a public file belongs to, because it arrives without a key: it would answer 404.
const ROUTER_CALL = 'createMediaRouter({ apiKey: process.env.DEVULTUR_SECRET ?? "" })';
const ROUTER_WITH_URL =
	/createMediaRouter\(\{\n\tapiKey: process\.env\.DEVULTUR_SECRET \?\? "",\n\tbaseUrl: "(https:[^"\n]+)",\n\}\)/;

const withProjectUrl = (code: string, projectUrl: string) =>
	code.replace(
		ROUTER_CALL,
		`createMediaRouter({\n\tapiKey: process.env.DEVULTUR_SECRET ?? "",\n\tbaseUrl: ${JSON.stringify(projectUrl)},\n})`,
	);

const withoutProjectUrl = (code: string) => code.replace(ROUTER_WITH_URL, ROUTER_CALL);

const inSourceDir = ({ sourceDir }: AppProject, path: string) => (sourceDir ? `${sourceDir}/${path}` : path);

export const uploadRulePath = (project: AppProject): string | null =>
	project.framework && inSourceDir(project, UPLOAD_RULE[project.framework]);

const importNameOf = (path: string) => parse(path).name.toLowerCase();

// `lib/media/index.ts` or `lib/media.js` answer the same import, and `page.jsx`, the same route. On the disks of Mac and Windows,
// `lib/Media.ts` is the same file.
async function sameNameIn(root: string, path: string): Promise<string | null> {
	const siblings = await readdir(join(root, dirname(path))).catch(() => [] as string[]);
	const taken = siblings.find((sibling) => importNameOf(sibling) === importNameOf(path));
	return taken === undefined ? null : posix.join(posix.dirname(path), taken);
}

/** The media router the example creates, to name it. */
export const mediaRouterPath = (project: AppProject) => inSourceDir(project, "lib/media.ts");

/**
 * The address of the router `init` created: `null` if it is the default one, and `undefined` if there is no router or it is no longer
 * the example's. One written by the user may name another service, and that one must not be sent the key.
 */
export async function routerAddress(project: AppProject): Promise<string | null | undefined> {
	if (!project.framework || project.hasConvex) return undefined;
	const code = await readFile(join(project.root, mediaRouterPath(project)), "utf8").catch(() => null);
	const template = await readFile(join(TEMPLATES_DIR, project.framework, "lib/media.ts"), "utf8");
	if (code === null || withoutProjectUrl(code) !== template) return undefined;
	return ROUTER_WITH_URL.exec(code)?.[1] ?? null;
}

/** The example for this app, or `null` if there isn't one. With Convex, its component creates the files. */
export async function exampleFor(project: AppProject): Promise<Example | null> {
	if (!project.framework || project.hasConvex) return null;
	if (project.exampleBlocker) return { files: [], blocker: project.exampleBlocker };
	const templates = join(TEMPLATES_DIR, project.framework);
	const names = await readdir(templates, { recursive: true });
	const example = names
		.filter((name) => /\.tsx?$/.test(name))
		.map((name) => ({ source: join(templates, name), path: inSourceDir(project, name.split(sep).join("/")) }));
	const files: ExampleFile[] = [];
	for (const { source, path } of example) {
		const existing = await readFile(join(project.root, path), "utf8").catch(() => null);
		if (existing !== null && withoutProjectUrl(existing) === (await readFile(source, "utf8"))) continue;
		// They import each other: if one can't be created, none is.
		const taken = await sameNameIn(project.root, path);
		if (taken) return { files: [], blocker: `${taken} already exists` };
		files.push({ path, source });
	}
	const taken = files.length > 0 ? await takenRoute(project, new Set(example.map(({ path }) => path))) : null;
	if (taken) return { files: [], blocker: `${taken} already answers one of its URLs` };
	return { files: files.sort((a, b) => a.path.localeCompare(b.path)), blocker: null };
}

/**
 * Creates the missing ones and returns them. It looks again: approving and installing take minutes, and someone may have created one.
 * `projectUrl`: the address of the project just connected, or `null` if the app already had a key and which project it is isn't known.
 */
export async function createExample(project: AppProject, projectUrl: string | null): Promise<Example | null> {
	const example = await exampleFor(project);
	for (const { path, source } of example?.files ?? []) {
		await mkdir(dirname(join(project.root, path)), { recursive: true });
		const code = await readFile(source, "utf8");
		await writeFile(join(project.root, path), projectUrl ? withProjectUrl(code, projectUrl) : code, { flag: "wx" });
	}
	return example;
}
