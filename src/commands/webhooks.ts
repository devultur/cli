// `devultur webhooks get | set | remove`. The signing secret goes to an env file and is never printed.
import { type Action, type ActionRun, CHANGE_HELP, commandWithActions } from "../account/action";
import { CliError } from "../account/api";
import { checkEnvTarget, envTargetOf, prepareEnvTarget, saveEnvValue } from "../account/env-value";
import { WEBHOOK_SECRET_NOTE } from "../account/env-value-note";
import { UsageError } from "../account/usage-error";

const SECRET_VARIABLE = "DEVULTUR_WEBHOOK_SECRET";

const USAGE = `Usage: devultur webhooks <action> [options]

Actions:
  get                     Where the project sends its events
  set <url>               Send them to that address, or change which ones it gets
  remove                  Stop sending them

A transcode or captions request only sends its events if it names this address in its callbackUrl.

Options:
  --project <slug>        The project. Default: the one in this folder's devultur.json
  --live                  The production one. Default: the one for tests
  --file-events <on|off>      set: also when a file is deleted or replaced, or its lock changes
  --download-events <on|off>  set: also when somebody uses a download link
  --file <path>           set: where to save the secret of a new webhook. Default: .env.local or the one your app
                          reads, and .env.production.local with --live
  --var <name>            set: the variable of the secret. Default: ${SECRET_VARIABLE}
${CHANGE_HELP}`;

const targetFlags = { project: { type: "string" }, live: { type: "boolean" } } as const;

const targetOf = async (run: ActionRun) => ({
	project: await run.project(),
	environment: run.flags.live ? "live" : "test",
});

interface Webhook {
	url: string;
	fileEvents: boolean;
	downloadEvents: boolean;
}

/** As the service compares them: it completes and orders what's written. */
function isSameUrl(left: string, right: string): boolean {
	const complete = (url: string) => (URL.canParse(url) ? new URL(url).href : url);
	return complete(left) === complete(right);
}

const describe = ({ url, fileEvents, downloadEvents }: Webhook) =>
	`${url}  file events: ${fileEvents ? "on" : "off"}, download events: ${downloadEvents ? "on" : "off"}`;

function switchOf(run: ActionRun, name: string): boolean | undefined {
	const value = run.text(name);
	if (value === undefined) return undefined;
	if (value === "on" || value === "off") return value === "on";
	throw new UsageError(`--${name} is on or off`);
}

const get: Action = {
	flags: targetFlags,
	async run(run) {
		const target = await targetOf(run);
		const result = await run.perform("webhooks.get", target);
		const webhook = result.webhook as Webhook | null;
		return { data: result, lines: [webhook ? describe(webhook) : `There's no ${target.environment} webhook.`] };
	},
};

const set: Action = {
	positionals: ["url"],
	isChange: true,
	flags: {
		...targetFlags,
		"file-events": { type: "string" },
		"download-events": { type: "string" },
		file: { type: "string" },
		var: { type: "string" },
	},
	async run(run, [url = ""]) {
		const target = await targetOf(run);
		const [fileEvents, downloadEvents] = [switchOf(run, "file-events"), switchOf(run, "download-events")];
		const envTarget = await envTargetOf(run.context, {
			file: run.text("file"),
			variable: run.text("var") ?? SECRET_VARIABLE,
			isLive: target.environment === "live",
		});
		// Only a new one has a secret to save.
		const current = (await run.read("webhooks.get", target)).webhook as Webhook | null;
		const isNew = current === null;
		if (current && !isSameUrl(current.url, url)) {
			throw new CliError("webhook_exists", `This environment already sends to ${current.url}. Remove it first`);
		}
		const warnings = isNew ? await checkEnvTarget(run.context, envTarget) : [];
		const events = [
			...(fileEvents === undefined ? [] : [`file events ${fileEvents ? "on" : "off"}`]),
			...(downloadEvents === undefined ? [] : [`download events ${downloadEvents ? "on" : "off"}`]),
		];
		const plan = [
			`${isNew ? "Send" : "Keep sending"} the ${target.environment} events of ${target.project} to ${url}${events.length > 0 ? `, with ${events.join(" and ")}` : ""}.`,
			...(isNew ? [`Save its secret as ${envTarget.variable} in ${envTarget.file}, out of git.`] : []),
			...warnings,
		];
		if (!(await run.confirms({ plan }))) return null;
		if (isNew) await prepareEnvTarget(run.context, envTarget);
		const { value: secret, result } = await run.performForSecret("secret", "webhooks.set", {
			...target,
			url,
			...(fileEvents !== undefined && { fileEvents }),
			...(downloadEvents !== undefined && { downloadEvents }),
		});
		const lines = [describe(result.webhook as Webhook)];
		if (!secret) return { data: result, lines };
		const backupWarnings = await saveEnvValue({ context: run.context, env: run.io.env }, envTarget, {
			value: secret,
			note: WEBHOOK_SECRET_NOTE,
		}).catch((error: Error) => {
			throw new Error(
				`${error.message}\nThe webhook's secret wasn't saved, and nobody can see it again. Remove the webhook and set it again.`,
			);
		});
		lines.push(`Its secret is ${envTarget.variable} in ${envTarget.file}.`, ...backupWarnings);
		const allWarnings = [...warnings, ...backupWarnings];
		return {
			data: {
				...result,
				savedIn: { file: envTarget.file, variable: envTarget.variable },
				...(allWarnings.length > 0 && { warnings: allWarnings }),
			},
			lines,
		};
	},
};

const remove: Action = {
	isChange: true,
	flags: targetFlags,
	async run(run) {
		const target = await targetOf(run);
		const plan = `Stop sending the ${target.environment} events of ${target.project}. Its secret stops working.`;
		if (!(await run.confirms({ plan: [plan], isRisky: true }))) return null;
		const result = await run.perform("webhooks.remove", target);
		return { data: result, lines: [`${result.removed} doesn't get events anymore.`] };
	},
};

export const webhooksCommand = commandWithActions(
	{ name: "webhooks", summary: "See, set and remove where a project sends its events", usage: USAGE },
	{ get, set, remove },
);
