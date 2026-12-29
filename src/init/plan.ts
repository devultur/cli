// What `init` is going to do in an app. All of it is shown before touching anything, and what is already done doesn't appear.
import { type Deployment, type Env, readDeployment } from "./convex";
import { type Example, exampleFor } from "./example";
import { COMPONENT_PACKAGE, installCommand, missingPackages } from "./packages";
import { type AppProject, FRAMEWORK_NAMES } from "./project";
import { type AppSecret, readSecret, SECRET_NAME, secretFileOf, TERMINAL } from "./secret-file";
import type { InitTools } from "./tools";

export interface InitOptions {
	isConfirmed: boolean;
	isDryRun: boolean;
	shouldInstall: boolean;
	hasExample: boolean;
}

export interface InitPlan {
	project: AppProject;
	/** The key the app already has. */
	secret: AppSecret | null;
	/** Where the new key goes, or `null` if the app already has one. */
	secretFile: string | null;
	/** `null`: the app doesn't use Convex, or doesn't have a deployment yet. */
	deployment: Deployment | null;
	/** Adds the component to `convex/`. Without its package there is nothing to do it with. */
	hasComponentStep: boolean;
	packages: string[];
	/** The ones it will be missing, because the person asked not to install anything. */
	skippedPackages: string[];
	example: Example | null;
}

export async function planInit(
	project: AppProject,
	options: InitOptions,
	{ env, tools }: { env: Env; tools: InitTools },
): Promise<InitPlan> {
	const deployment = project.hasConvex ? await readDeployment(project, env, tools) : null;
	// With Convex, the app uses the one of its deployment.
	const secret = deployment?.secret ?? (deployment?.hidden.secret ? null : await readSecret(project, env));
	const hasKey = secret !== null || deployment?.hidden.secret === true;
	const missing = missingPackages(project);
	const packages = options.shouldInstall ? missing : [];
	return {
		project,
		secret,
		secretFile: hasKey ? null : await secretFileOf(project),
		deployment,
		hasComponentStep:
			project.hasConvex && (project.dependencies.has(COMPONENT_PACKAGE) || packages.includes(COMPONENT_PACKAGE)),
		packages,
		skippedPackages: options.shouldInstall ? [] : missing,
		example: options.hasExample ? await exampleFor(project) : null,
	};
}

/** What the key is tested with: `null` if Convex doesn't show the deployment's key or URL. */
export const isKeyCheckable = ({ deployment }: InitPlan): boolean =>
	!deployment?.hidden.secret && !deployment?.hidden.apiUrl;

/** The key that will be used: "a test key", or which one it is if the app already has it somewhere else. */
const nameOfKey = ({ secret }: InitPlan, newKey: string) => (secret ? `the key that is ${secret.place}` : newKey);

function deploymentSteps({ name, secret, apiUrl, hidden }: Deployment, plan: InitPlan): string[] {
	const missing = [
		...(secret || hidden.secret ? [] : [nameOfKey(plan, "the key")]),
		...(apiUrl || hidden.apiUrl ? [] : ["the URL of Devultur"]),
	];
	return missing.length > 0 ? [`Save ${missing.join(" and ")} in your Convex deployment, ${name}.`] : [];
}

/** What is good to know before saying yes. */
function notes(plan: InitPlan): string[] {
	const { secret, deployment, example } = plan;
	const isKeyMissing = !deployment?.secret && !deployment?.hidden.secret;
	return [
		...(example?.blocker ? [`The example isn't added, because ${example.blocker}.`] : []),
		...(secret?.place === TERMINAL && !deployment
			? [`Your app uses the ${SECRET_NAME} in this terminal, so no key is saved in its files.`]
			: []),
		...(deployment?.isSelfHosted && isKeyMissing
			? [`Check that ${deployment.name} isn't the Convex of production: it gets ${nameOfKey(plan, "a test key")}.`]
			: []),
	];
}

export function describePlan(plan: InitPlan): string {
	const { project, secretFile, deployment, packages, example } = plan;
	const steps = [
		...(secretFile
			? [
					"Connect it to a project in your Devultur account. You choose the project in the browser.",
					`Save the project's API key in ${secretFile}, out of git.`,
				]
			: []),
		...(isKeyCheckable(plan) ? ["Check that Devultur accepts the key."] : []),
		...(packages.length > 0 ? [`Run ${installCommand(project, packages).join(" ")}`] : []),
		...(deployment ? deploymentSteps(deployment, plan) : []),
		...(plan.hasComponentStep ? ["Add the Devultur component to convex/, if it isn't there yet."] : []),
		...(example?.files.map(({ path }) => `Create ${path}`) ?? []),
	];
	const framework = project.framework ? ` (${FRAMEWORK_NAMES[project.framework]})` : "";
	return [
		`devultur init will do this in ${project.name}${framework}:`,
		...steps.map((step) => `  - ${step}`),
		...notes(plan).map((note) => `\n${note}`),
	].join("\n");
}
