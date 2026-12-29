// `devultur settings get | set`: the rules of a project, without secrets.
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { type Action, type ActionRun, CHANGE_HELP, commandWithActions } from "../account/action";
import { decodeText, type Fields, isFields } from "../account/project-file";
import { changeSettings } from "../account/settings-change";
import { UsageError } from "../account/usage-error";

const USAGE = `Usage: devultur settings <action> [options]

Actions:
  get                     The project's settings, in JSON. set takes the same
  set <json>              Change the ones you name. The rest stay as they are, and null removes a rule

Options:
  --project <slug>        The project. Default: the one in this folder's devultur.json
  --file <path>           set: read the JSON from a file, instead of <json>
${CHANGE_HELP}

Example (in Windows PowerShell, use --file):
  devultur settings set --project my-app '{"upload":{"image":{"maxSizeBytes":10000000,"accept":["image/*"]}}}'`;

const project = { type: "string" } as const;

const get: Action = {
	flags: { project },
	async run(run) {
		const result = await run.perform("settings.get", { project: await run.project() });
		return { data: result, lines: JSON.stringify(result.settings, null, 2).split("\n") };
	},
};

/** What `settings get --json` prints. */
const isAnswer = (value: Fields): value is { settings: Fields } =>
	Object.keys(value).join() === "settings" && isFields(value.settings);

async function requestOf(run: ActionRun, inline: string | undefined): Promise<Fields> {
	const file = run.text("file");
	if ((file === undefined) === (inline === undefined)) {
		throw new UsageError("Say the settings once: as JSON, or with --file");
	}
	const text = file === undefined ? inline : decodeText(await readFile(resolve(run.context.root, file)));
	let value: unknown;
	try {
		value = JSON.parse(text as string);
	} catch {
		throw new UsageError(`${file ?? "The settings"} isn't valid JSON`);
	}
	if (isFields(value)) {
		// `project` is said once, in its flag: here it would change another one.
		if (!Object.hasOwn(value, "project")) return isAnswer(value) ? value.settings : value;
		throw new UsageError("The project goes in --project, not in the settings");
	}
	throw new UsageError("The settings have to be a JSON object");
}

const set: Action = {
	hasOptionalPositional: true,
	isChange: true,
	flags: { project, file: { type: "string" } },
	run: async (run, [inline]) =>
		changeSettings(run, { project: await run.project(), requestFor: () => requestOf(run, inline) }),
};

export const settingsCommand = commandWithActions(
	{ name: "settings", summary: "See and change a project's settings", usage: USAGE },
	{ get, set },
);
