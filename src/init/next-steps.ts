// What is left for the person to do when `init` ends.
import { DEFAULT_API_BASE_URL, keyEnvironmentOf } from "@devultur/cloud";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Deployment } from "./convex";
import { mediaRouterPath, uploadRulePath } from "./example";
import { COMPONENT_PACKAGE, execCommand, installCommand } from "./packages";
import type { InitPlan } from "./plan";
import { DEV_VARS, readsEveryFile, SECRET_NAME } from "./secret-file";

const DOCS_URL = "https://docs.devultur.com/getting-started/";
const CONVEX_DOCS_URL = "https://www.npmjs.com/package/@devultur/convex";
const TEST_KEY =
	"This is a test key: what it uploads is deleted after 7 days. For production, create a live key in the dashboard.";

/** The default one can't deliver public files: they arrive without a key, and which project they belong to isn't known. */
const PROJECT_ADDRESS = "https://<your project's slug>.devultur.app";

/** What was there at the end. */
interface Outcome {
	/** The one the app ended up using, or `null` if Convex doesn't show it. */
	key: string | null;
	/** `null`: the app already had a key, and which project it is isn't known. */
	projectUrl: string | null;
	/** The one of the example's router. `null`: it uses the default one. */
	routerUrl: string | null | undefined;
}

/** The one the deployment already has, if it is a project's. */
function ownAddressOf(deployment: Deployment | null): string | null {
	const url = deployment?.apiUrl?.replace(/\/+$/, "") ?? null;
	return url === DEFAULT_API_BASE_URL ? null : url;
}

/** Installing what the person asked not to install. */
function installSteps({ project, skippedPackages }: InitPlan): string[] {
	if (skippedPackages.length === 0) return [];
	const isComponentMissing = skippedPackages.includes(COMPONENT_PACKAGE);
	const next = isComponentMissing ? " and then devultur init again, to add the component to convex/." : "";
	return [`Run ${installCommand(project, skippedPackages).join(" ")}${next}`];
}

function convexSteps({ project, deployment }: InitPlan, { projectUrl }: Outcome): string[] {
	const convexDev = execCommand(project, "convex", "dev").join(" ");
	return [
		deployment
			? `Run ${convexDev}`
			: `Run ${convexDev} to create your deployment, and then devultur init again to save the key in it.`,
		`Wrap your app in DevulturProvider, as in ${CONVEX_DOCS_URL}, with baseUrl="${projectUrl ?? ownAddressOf(deployment) ?? PROJECT_ADDRESS}". Your files are shown from there.`,
		"Decide who can upload and see files in the guard of convex/devultur.ts. For now, anyone signed in can.",
	];
}

/** The ones that put their `.env` files in the server's environment. For the others it isn't known. */
const ENV_READERS = ["next", "@tanstack/react-start"];

function readingSteps({ project, secretFile }: InitPlan): string[] {
	const isRead =
		secretFile === DEV_VARS ? !readsEveryFile(project) : ENV_READERS.some((name) => project.dependencies.has(name));
	if (!secretFile || isRead) return [];
	return [`Make sure that your server reads the ${SECRET_NAME} in ${secretFile}.`];
}

/** Since its version 2, Cloudflare's plugin for Vite only gives the Worker the variables this file names. */
const WORKER_CONFIG = "cloudflare.config.ts";

function workerSteps({ project }: InitPlan): string[] {
	if (!existsSync(join(project.root, WORKER_CONFIG))) return [];
	return [
		`Add ${SECRET_NAME}: bindings.secret() to env in ${WORKER_CONFIG}, if it isn't there. Without it, your Worker doesn't get the key.`,
	];
}

function exampleSteps(plan: InitPlan, { projectUrl, routerUrl }: Outcome): string[] {
	const { project, example } = plan;
	if (!example || example.blocker) {
		return [...workerSteps(plan), ...readingSteps(plan), `Upload your first file with the guide: ${DOCS_URL}`];
	}
	return [
		...workerSteps(plan),
		"Start your app and open /devultur.",
		`Decide who can upload in ${uploadRulePath(project)}. Until you change it, uploads only work in development.`,
		...(routerUrl === null
			? [
					`If you'll have public files, add your project's address to ${mediaRouterPath(project)}: baseUrl: "${projectUrl ?? PROJECT_ADDRESS}".`,
				]
			: []),
	];
}

export function nextSteps(plan: InitPlan, outcome: Outcome): string {
	const { key } = outcome;
	const steps = [
		...installSteps(plan),
		...(plan.project.hasConvex ? convexSteps(plan, outcome) : exampleSteps(plan, outcome)),
	];
	if (key && keyEnvironmentOf(key) === "test") steps.push(TEST_KEY);
	return ["Next:", ...steps.map((step, index) => `  ${index + 1}. ${step}`)].join("\n");
}
