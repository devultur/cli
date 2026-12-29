// `devultur init [--yes] [--dry-run] [--no-install] [--no-example]`: gets an app ready to upload files. It can be run
// again: what is already done isn't done twice, so after an error it goes on from there.

import { DEFAULT_API_BASE_URL, projectBaseUrl } from "@devultur/cloud";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { backUpNewSecret } from "../account/env-value";
import { addComponent, completeDeployment } from "../init/convex";
import { deviceName } from "../init/device";
import { createExample, mediaRouterPath, routerAddress } from "../init/example";
import { connectTerminal } from "../init/login";
import { nextSteps } from "../init/next-steps";
import { installCommand } from "../init/packages";
import { describePlan, type InitOptions, type InitPlan, isKeyCheckable, planInit } from "../init/plan";
import { type AppProject, detectProject } from "../init/project";
import { type AppSecret, prepareSecretFile, SECRET_NAME, saveSecret, secretInFile } from "../init/secret-file";
import { type InitTools, systemTools } from "../init/tools";
import { type CheckedAddress, verifyKey } from "../init/verify";
import type { Command, CommandIo } from "./types";

/** The last thing a failed installer says is the error. */
const ERROR_LINES = 15;

export const INIT_USAGE = `Usage: devultur init [options]

Gets the app in this folder ready to upload files: connects it to a project in your Devultur account, saves its API key,
installs the packages, adds an example page and checks the key. It shows the plan and asks before it changes anything.

Options:
  --yes           Don't ask. Needed without a terminal, as in a script or a coding agent
  --dry-run       Only show the plan
  --no-install    Don't install packages
  --no-example    Don't create the example files

Environment:
  DEVULTUR_API_URL      API base URL (default ${DEFAULT_API_BASE_URL})

It prints a link that somebody with a Devultur account has to open to approve the connection.
Run it again after an error: it goes on from where it stopped.`;

/** argv → validated options. Pure: touches neither disk nor network. */
export function parseInitArgs(args: string[]): InitOptions | { error: string } {
	try {
		const { values } = parseArgs({
			args,
			options: {
				yes: { type: "boolean", short: "y" },
				"dry-run": { type: "boolean" },
				"no-install": { type: "boolean" },
				"no-example": { type: "boolean" },
			},
		});
		return {
			isConfirmed: Boolean(values.yes),
			isDryRun: Boolean(values["dry-run"]),
			shouldInstall: !values["no-install"],
			hasExample: !values["no-example"],
		};
	} catch (error) {
		return { error: messageOf(error) };
	}
}

interface StepContext {
	apiUrl: string;
	env: CommandIo["env"];
	log: CommandIo["log"];
	tools: InitTools;
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

interface Connection {
	secret: AppSecret;
	/** `null` with another API, like one for tests: its projects don't live in `devultur.app`. */
	projectUrl: string | null;
}

async function connect(project: AppProject, fileName: string, context: StepContext): Promise<Connection> {
	const { apiUrl, env, log, tools } = context;
	const { gitignore } = await prepareSecretFile(project, fileName, tools);
	const { key, keyName, project: chosen } = await connectTerminal({ apiUrl, deviceName: deviceName(), log, tools });
	const file = await saveSecret(project, { name: fileName, key }, { env, tools }).catch((error: unknown) => {
		throw new Error(
			`${messageOf(error)}\nThe new key "${keyName}" of ${chosen.name} wasn't saved, and nobody can see it again: delete it in the dashboard.`,
		);
	});
	const ignored = (gitignore ?? file.gitignore) ? ", now in .gitignore" : "";
	const projectUrl = apiUrl === DEFAULT_API_BASE_URL ? projectBaseUrl(chosen.slug) : null;
	log(
		`Connected to ${chosen.name}${projectUrl ? `, at ${projectUrl}` : ""}. The key "${keyName}" is in ${fileName}${ignored}.`,
	);
	for (const line of await backUpNewSecret(
		{ context: { root: project.root, tools }, env },
		{ file: fileName, variable: SECRET_NAME },
	)) {
		log(line);
	}
	if (!file.isGitSure) log(`Git couldn't say if ${fileName} is already in it. Check it before you commit.`);
	return {
		secret: secretInFile(key, fileName),
		projectUrl,
	};
}

async function install(project: AppProject, packages: readonly string[], { log, tools }: StepContext): Promise<void> {
	const command = installCommand(project, packages);
	log(`Running ${command.join(" ")}...`);
	const { exitCode, output } = await tools.run(command, { cwd: project.root });
	if (exitCode === 0) return;
	throw new Error(`${command.join(" ")} failed:\n${output.trim().split("\n").slice(-ERROR_LINES).join("\n")}`);
}

/** The one the app uses. The one another run left may be of another project, which doesn't accept this key. */
async function addressOf({ project, deployment }: InitPlan, newUrl: string): Promise<CheckedAddress> {
	if (deployment?.apiUrl) return { url: deployment.apiUrl, place: "DEVULTUR_API_URL of your Convex deployment" };
	const routerUrl = await routerAddress(project);
	return routerUrl ? { url: routerUrl, place: mediaRouterPath(project) } : { url: newUrl, place: null };
}

async function applyPlan(plan: InitPlan, context: StepContext): Promise<void> {
	const { project, secretFile, deployment, packages } = plan;
	const { apiUrl, log, tools } = context;
	const connection = secretFile ? await connect(project, secretFile, context) : null;
	const secret = connection?.secret ?? plan.secret;
	const projectUrl = connection?.projectUrl ?? null;
	// Before anything else: a key that no longer works never reaches the deployment, where it would have to be removed too.
	if (secret && isKeyCheckable(plan)) {
		await verifyKey(secret, await addressOf(plan, projectUrl ?? apiUrl));
		log(`Devultur accepts the key ${secret.place}.`);
	} else {
		log("Your Convex deployment keeps the key or the URL as a secret, so the key wasn't checked.");
	}
	if (packages.length > 0) await install(project, packages, context);
	// Before the component: Convex rejects it if its variables are missing.
	if (deployment) await completeDeployment(project, deployment, { secret, apiUrl }, tools);
	if (plan.hasComponentStep) log(await addComponent(project, tools));
	const example = plan.example && (await createExample(project, projectUrl));
	if (example?.files.length) log(`Created ${example.files.map(({ path }) => path).join(", ")}.`);
	if (example?.blocker && !plan.example?.blocker) log(`The example wasn't added, because ${example.blocker}.`);
	const routerUrl = await routerAddress(project);
	log(`\n${nextSteps({ ...plan, example }, { key: secret?.key ?? null, projectUrl, routerUrl })}`);
}

async function initProject(
	project: AppProject,
	options: InitOptions,
	{ io, tools }: { io: CommandIo; tools: InitTools },
): Promise<number> {
	if (project.hasConvex) io.log("Asking Convex what your deployment already has...");
	const plan = await planInit(project, options, { env: io.env, tools });
	io.log(describePlan(plan));
	if (options.isDryRun) return 0;
	if (!options.isConfirmed && !tools.isInteractive) {
		io.error("\nNobody can answer here. Run it with --yes to go ahead.");
		return 2;
	}
	if (!options.isConfirmed && !(await tools.confirm("\nGo ahead?"))) {
		io.log("Nothing was changed.");
		return 1;
	}
	const apiUrl = (io.env.DEVULTUR_API_URL || DEFAULT_API_BASE_URL).replace(/\/+$/, "");
	await applyPlan(plan, { apiUrl, env: io.env, log: io.log, tools });
	return 0;
}

export interface InitEnvironment {
	root: string;
	tools: InitTools;
}

/** Runs `init` in a given folder with given tools (the tests pass fake ones). */
export async function runInitCommand(
	args: string[],
	io: CommandIo,
	{ root, tools }: InitEnvironment = { root: process.cwd(), tools: systemTools },
): Promise<number> {
	const options = parseInitArgs(args);
	if ("error" in options) {
		io.error(`${options.error}\n\n${INIT_USAGE}`);
		return 2;
	}
	const project = await detectProject(root, io.env.npm_config_user_agent);
	if (!project) {
		const problem = existsSync(join(root, "package.json"))
			? "The package.json in this folder isn't valid JSON. Fix it"
			: "There's no package.json in this folder. Go to the folder of your app";
		io.error(`${problem} and run devultur init again.`);
		return 2;
	}
	try {
		return await initProject(project, options, { io, tools });
	} catch (error) {
		io.error(`\n${messageOf(error)}`);
		return 1;
	}
}

export const initCommand: Command = {
	name: "init",
	summary: "Get an app ready to upload files: connect it, install, add an example",
	usage: INIT_USAGE,
	run: (args, io) => runInitCommand(args, io),
};
