// An app with Convex: Devultur's component goes in `convex/`, and its key and the service's URL, in the deployment's environment.
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { readBytes, valueIn } from "./env-file";
import { isOlderThan, type Version, versionOf } from "./package-json";
import { execCommand } from "./packages";
import type { AppProject } from "./project";
import { type AppSecret, assertApiKey, SECRET_NAME } from "./secret-file";
import type { InitTools } from "./tools";

const API_URL_NAME = "DEVULTUR_API_URL";
/** From this one on, `convex env set` reads the value from stdin: any process of the machine could see it in the arguments. */
const OLDEST_CONVEX: Version = [1, 27];
/** With one of these, Convex's CLI stops using the deployment of `convex dev`. The first one with a value wins. */
const DEPLOY_KEY_NAMES = ["CONVEX_DEPLOY_KEY", "CONVEX_DEPLOYMENT_TOKEN"];
/** With this value, Convex acts as if the deploy key weren't there. */
const IGNORED_DEPLOY_KEY = "<ignore_deploy_key>";
/** What `convex dev` writes the first time. Without it, Convex's CLI would ask to sign in. */
const DEPLOYMENT_NAMES = ["CONVEX_DEPLOYMENT", "CONVEX_SELF_HOSTED_URL"];
/** The types that aren't production. A name without a type may be, and Convex uses it all the same. */
const DEVELOPMENT_TYPES = ["dev", "local", "anonymous"];
/** With a local deployment, Convex starts its own backend. Without network, some versions answer and never end. */
const COMMAND_MS = 3 * 60_000;

/** The app's development deployment, with what it already keeps. */
export interface Deployment {
	/** As Convex names it: "dev:happy-otter-1". */
	name: string;
	/** A self-hosted Convex: nothing says whether it is the production one. */
	isSelfHosted: boolean;
	/** The app's key. It isn't changed. */
	secret: AppSecret | null;
	/** Which service the app talks to: it can be its own domain. It isn't changed either. */
	apiUrl: string | null;
	/** What is kept as a secret: Convex says it is there, but not its value. */
	hidden: { secret: boolean; apiUrl: boolean };
}

/** This terminal's variables, which win over the app's files. */
export type Env = Record<string, string | undefined>;

const isSelfHosted = (deployment: string) => /^https?:/.test(deployment);

/** The deployment Convex's CLI uses in this folder, or `null` if the app doesn't have one yet. */
async function deploymentNameOf(root: string, env: Env): Promise<string | null> {
	const files = await Promise.all([".env.local", ".env"].map((file) => readBytes(join(root, file))));
	// Like dotenv: the terminal wins, then the first file that names it, even when it is empty.
	const lookUp = (name: string) =>
		env[name] ?? files.map((text) => valueIn(text, name)).find((value) => value !== null);
	const variables = [...DEPLOY_KEY_NAMES, ...DEPLOYMENT_NAMES].map((name) => ({ name, value: lookUp(name) }));
	const chosen = variables.find(({ value }) => value && value !== IGNORED_DEPLOY_KEY);
	if (!chosen?.value) return null;
	// A deploy key is the deployment, `|` and a secret.
	const [deployment = ""] = chosen.value.split("|");
	const [type = ""] = deployment.split(":");
	if (isSelfHosted(deployment) || (deployment.includes(":") && DEVELOPMENT_TYPES.includes(type))) return deployment;
	throw new Error(
		`${chosen.name} doesn't point to a development deployment, and devultur init connects a test key. Remove ${chosen.name} from this terminal and from your .env files, choose a development deployment with convex dev, and run devultur init again.`,
	);
}

interface Variable {
	/** `null`: it is a secret, and Convex doesn't show it. */
	value: string | null;
}

/**
 * The value Convex answered: the last line of stdout. Up to 1.51.0, older versions say right there that they are
 * reconnecting. Neither a key nor a URL has spaces, and those notices do.
 */
const answerIn = (stdout: string) => /(?:^|\n)(\S+)\s*$/.exec(stripVTControlCharacters(stdout))?.[1] ?? null;

async function readVariable(project: AppProject, name: string, { run }: InitTools): Promise<Variable | null> {
	const command = execCommand(project, "convex", "env", "get", name);
	const { exitCode, stdout, output } = await run(command, { cwd: project.root, timeoutMs: COMMAND_MS });
	// With any exit code: one that kept waiting, or that failed on closing, had already answered.
	const value = answerIn(stdout);
	if (value) return { value };
	const said = stripVTControlCharacters(output);
	// When it isn't there, Convex says where it looked: "not found (on prod deployment happy-otter-1)".
	const [, type] = /\(on (\w+) deployment /.exec(said) ?? [];
	if (type && !DEVELOPMENT_TYPES.includes(type)) {
		throw new Error(
			`Convex uses a ${type} deployment in this folder, and devultur init connects a test key. Choose a development one with convex dev and run devultur init again.`,
		);
	}
	if (/variable "?\w+"? not found/.test(said) || (exitCode === 0 && !stdout.trim())) return null;
	if (said.includes("is a secret")) return { value: null };
	// Without knowing if it is already there, saving another value could overwrite it. What stdout has may be that value.
	const answer = stdout.trim()
		? `Its answer isn't shown here, because it may be the value. To see it, run ${command.join(" ")}`
		: output.trim();
	throw new Error(`Convex didn't say if your deployment already has a ${name}:\n${answer}`);
}

/** The app's deployment, or `null` if it doesn't have one yet. */
export async function readDeployment(project: AppProject, env: Env, tools: InitTools): Promise<Deployment | null> {
	const name = await deploymentNameOf(project.root, env);
	if (!name) return null;
	// One at a time: with a local deployment, each command starts its own backend, and two at once get in each other's way.
	const key = await readVariable(project, SECRET_NAME, tools);
	const apiUrl = await readVariable(project, API_URL_NAME, tools);
	if ((!key || !apiUrl) && isOlderThan(OLDEST_CONVEX, await versionOf(project.root, "convex"))) {
		throw new Error(
			`To save the key in your deployment, devultur init needs convex ${OLDEST_CONVEX.join(".")} or newer. Update it and try again.`,
		);
	}
	const removal = `run ${execCommand(project, "convex", "env", "remove", SECRET_NAME).join(" ")}`;
	return {
		name,
		isSelfHosted: isSelfHosted(name),
		secret: key?.value ? assertApiKey({ key: key.value, place: "in your Convex deployment", removal }) : null,
		apiUrl: apiUrl?.value ?? null,
		hidden: { secret: key?.value === null, apiUrl: apiUrl?.value === null },
	};
}

async function setVariable(project: AppProject, name: string, value: string, tools: InitTools): Promise<void> {
	// Without a value in the arguments, `convex env set` reads it from stdin.
	const command = execCommand(project, "convex", "env", "set", name);
	const { exitCode, output } = await tools.run(command, { cwd: project.root, input: value, timeoutMs: COMMAND_MS });
	if (exitCode === 0) return;
	// One that kept waiting, or that failed on closing, may have saved it before.
	const saved = await readVariable(project, name, tools).catch(() => null);
	if (saved?.value === value) return;
	throw new Error(`Convex didn't save ${name}:\n${output.trim().replaceAll(value, "(its value)")}`);
}

/**
 * Saves what the deployment is missing. It reads each variable again before saving it: approving in the browser and
 * installing take minutes, and someone may have set it.
 */
export async function completeDeployment(
	project: AppProject,
	deployment: Deployment,
	{ secret, apiUrl }: { secret: AppSecret | null; apiUrl: string },
	tools: InitTools,
): Promise<void> {
	// The key goes last: if something fails before, the next time it doesn't look like everything is done.
	const isUrlMissing = !deployment.apiUrl && !deployment.hidden.apiUrl;
	if (isUrlMissing && !(await readVariable(project, API_URL_NAME, tools))) {
		await setVariable(project, API_URL_NAME, apiUrl, tools);
	}
	if (!secret || deployment.secret) return;
	if (await readVariable(project, SECRET_NAME, tools)) {
		throw new Error(
			`There's a ${SECRET_NAME} in your Convex deployment now, so it wasn't changed. Your app doesn't use the one ${secret.place}: if you don't need it, delete that key in the dashboard.`,
		);
	}
	await setVariable(project, SECRET_NAME, secret.key, tools);
}

/** Adds the component to `convex/` and returns what it told: which files it touched and what to review by hand. */
export async function addComponent(project: AppProject, { run }: InitTools): Promise<string> {
	const { exitCode, output } = await run(execCommand(project, "devultur-init"), { cwd: project.root });
	if (exitCode !== 0) throw new Error(`The Devultur component wasn't added to convex/:\n${output.trim()}`);
	// What follows are its own next steps; `init` already did the first one and tells the others.
	return output.split("📋")[0]?.trimEnd() ?? "";
}
