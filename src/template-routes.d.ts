// The routes the app declares in its `routeTree.gen.ts` when the ones in `templates/tanstack-start/routes/` appear. A TanStack
// Start app also loads its types, which add `server` to `createFileRoute`.
import "@tanstack/react-start";
import type { AnyRoute } from "@tanstack/react-router";

interface TemplateRoute<Path extends string> {
	id: Path;
	path: Path;
	fullPath: Path;
	preLoaderRoute: unknown;
	parentRoute: AnyRoute;
}

declare module "@tanstack/react-router" {
	interface FileRoutesByPath {
		"/devultur": TemplateRoute<"/devultur">;
		"/api/media/upload": TemplateRoute<"/api/media/upload">;
	}
}
