// `devultur keys list | create | revoke`. A new key goes to an env file and is never printed.
import { type Action, CHANGE_HELP, commandWithActions } from "../account/action";
import { checkEnvTarget, envTargetOf, prepareEnvTarget, saveEnvValue } from "../account/env-value";
import { SECRET_NAME } from "../init/secret-file";

const USAGE = `Usage: devultur keys <action> [options]

Actions:
  list                    The project's API keys, without their secrets
  create <name>           Create a key and save it in an env file of this folder. It's never printed
  revoke <name>           Revoke a key: what uses it stops working

Options:
  --project <slug>        The project. Default: the one in this folder's devultur.json
  --live                  create: a production key. Default: a test key, whose files are deleted after 7 days
  --scopes <a,b>          create: what it can do. Default: what an app that uploads and shows files needs
  --path-prefix <path>    create: only for files under this path
  --file <path>           create: where to save it. Default: .env.local or the one your app reads, and
                          .env.production.local for a live key
  --var <name>            create: the variable. Default: ${SECRET_NAME}
${CHANGE_HELP}`;

const project = { type: "string" } as const;

interface Key {
	name: string;
	environment: string;
	prefix: string;
	scopes: string[];
}

const list: Action = {
	flags: { project },
	async run(run) {
		const result = await run.perform("keys.list", { project: await run.project() });
		const lines = (result.keys as Key[]).map(
			({ name, environment, prefix, scopes }) => `${name}  ${environment}  ${prefix}…  ${scopes.join(", ")}`,
		);
		return { data: result, lines: lines.length > 0 ? lines : ["This project has no keys."] };
	},
};

const create: Action = {
	positionals: ["name"],
	isChange: true,
	flags: {
		project,
		live: { type: "boolean" },
		scopes: { type: "string" },
		"path-prefix": { type: "string" },
		file: { type: "string" },
		var: { type: "string" },
	},
	async run(run, [name = ""]) {
		const slug = await run.project();
		const environment = run.flags.live ? "live" : "test";
		const [scopes, pathPrefix] = [run.text("scopes"), run.text("path-prefix")];
		const target = await envTargetOf(run.context, {
			file: run.text("file"),
			variable: run.text("var") ?? SECRET_NAME,
			isLive: environment === "live",
		});
		const warnings = await checkEnvTarget(run.context, target);
		const plan = [
			`Create the ${environment} key ${name} in ${slug}${scopes ? `, with ${scopes}` : ""}${pathPrefix ? `, only for ${pathPrefix}` : ""}.`,
			`Save it as ${target.variable} in ${target.file}, out of git.`,
			...warnings,
		];
		if (!(await run.confirms({ plan }))) return null;
		await prepareEnvTarget(run.context, target);
		const { value: key, result: created } = await run.performForSecret("key", "keys.create", {
			project: slug,
			name,
			environment,
			...(scopes && {
				scopes: scopes
					.split(",")
					.map((scope) => scope.trim())
					.filter(Boolean),
			}),
			...(pathPrefix && { pathPrefix }),
		});
		if (!key) throw new Error("Devultur didn't give a key. See the ones there are with devultur keys list.");
		const backupWarnings = await saveEnvValue({ context: run.context, env: run.io.env }, target, {
			value: key,
			note: "your Devultur API key, only for your server",
		}).catch((error: Error) => {
			throw new Error(
				`${error.message}\nThe new key wasn't saved, and nobody can see it again. Revoke it: devultur keys revoke ${created.name} --project ${slug}`,
			);
		});
		const savedIn = { file: target.file, variable: target.variable };
		const allWarnings = [...warnings, ...backupWarnings];
		return {
			data: { ...created, project: slug, savedIn, ...(allWarnings.length > 0 && { warnings: allWarnings }) },
			lines: [
				`Created ${created.name} (${created.prefix}…). It's ${target.variable} in ${target.file}.`,
				...backupWarnings,
			],
		};
	},
};

const revoke: Action = {
	positionals: ["name"],
	isChange: true,
	flags: { project },
	async run(run, [name = ""]) {
		const slug = await run.project();
		const plan = `Revoke the key ${name} of ${slug}, and the keys made with it. What uses them stops working.`;
		if (!(await run.confirms({ plan: [plan], isRisky: true }))) return null;
		const result = await run.perform("keys.revoke", { project: slug, name });
		return { data: result, lines: [`Revoked ${result.revoked}.`] };
	},
};

export const keysCommand = commandWithActions(
	{ name: "keys", summary: "List, create and revoke a project's API keys", usage: USAGE },
	{ list, create, revoke },
);
