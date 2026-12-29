// Which URL each of the app's route files answers: another one that answers one of the example's breaks the build, or hides it.
import { readdir } from "node:fs/promises";
import { join, sep } from "node:path";
import { type AppProject, Framework } from "./project";

/** The example's, without the first `/`. */
const EXAMPLE_ROUTES = ["devultur", "api/media/upload"];

interface RouteFolder {
	/** Relative to the code's folder. */
	folder: string;
	/** A file's URL, or `null` if it isn't a route. */
	routeOf(path: string): string | null;
	/**
	 * A route goes inside the one that has its shorter URL: a page of the example would hide the ones under it. This way
	 * `devultur.index.tsx`, `devultur.route.tsx` and `devultur.lazy.tsx` count too, which are the same one.
	 */
	isNested?: boolean;
}

const CODE = /\.[jt]sx?$/;
/** In Next the app chooses them: it may be another (`page.mdx`) or a double one (`devultur.page.tsx`). */
const ANY_EXTENSION = /(?:\.\w+)+$/;
const isGroup = (segment: string) => /^\(.*\)$/.test(segment);
/** `upload/[[...path]]` answers `upload` too. */
const isOptional = (segment: string) => segment.startsWith("[[...");
const nextRoute = (segments: string[]) =>
	segments.filter((segment) => !isGroup(segment) && !segment.startsWith("@") && !isOptional(segment)).join("/");

/** The ones that don't show in TanStack Start's URL: groups, what starts with `_` and an optional parameter (`{-$locale}`). */
const isHidden = (segment: string) => isGroup(segment) || segment.startsWith("_") || segment.startsWith("{-$");

const ROUTE_FOLDERS: Record<Framework, RouteFolder[]> = {
	[Framework.NEXT]: [
		{
			folder: "app",
			routeOf(path) {
				const segments = path.split("/");
				return /^(?:page|route)\.\w+$/.test(segments.pop() ?? "") ? nextRoute(segments) : null;
			},
		},
		{
			folder: "pages",
			routeOf(path) {
				const name = path.replace(ANY_EXTENSION, "");
				return name === path ? null : nextRoute(name.split("/")).replace(/(?:^|\/)index$/, "");
			},
		},
	],
	[Framework.TANSTACK_START]: [
		{
			folder: "routes",
			isNested: true,
			// A dot separates like a folder does (`api.media.upload.ts`).
			routeOf(path) {
				if (!CODE.test(path)) return null;
				const segments = path.replace(CODE, "").split(/[/.]/);
				const visible = segments.filter((segment) => !isHidden(segment));
				return visible.map((segment) => segment.replace(/_$/, "")).join("/");
			},
		},
	],
};

/** The app's file that already answers one of the example's URLs, or `null`. `own`: the example's files. */
export async function takenRoute(project: AppProject, own: ReadonlySet<string>): Promise<string | null> {
	if (!project.framework) return null;
	for (const { folder, routeOf, isNested } of ROUTE_FOLDERS[project.framework]) {
		const base = project.sourceDir ? `${project.sourceDir}/${folder}` : folder;
		const paths = await readdir(join(project.root, base), { recursive: true }).catch(() => [] as string[]);
		const taken = paths
			.map((path) => path.split(sep).join("/"))
			.filter((path) => !own.has(`${base}/${path}`))
			.find((path) => {
				const route = routeOf(path);
				return EXAMPLE_ROUTES.some((mine) => route === mine || (isNested && route?.startsWith(`${mine}/`)));
			});
		if (taken) return `${base}/${taken}`;
	}
	return null;
}
