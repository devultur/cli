// Changes a project's settings: says what changes, asks, and keeps a copy of how they were.
import type { ActionRun, Answer } from "./action";
import { CliError } from "./api";
import { makeRoom, removeBackup, saveBackup } from "./backups";
import type { Fields } from "./project-file";
import { settingsDiff } from "./settings-diff";

export const settingsOf = async (run: ActionRun, project: string) =>
	(await run.read("settings.get", { project })).settings as Fields;

/** From less to more time. */
const RETENTIONS = ["off", "30d", "60d", "90d", "120d", "240d", "1y", "forever"];

const losesOriginals = (current: unknown, next: unknown) =>
	next !== undefined && RETENTIONS.indexOf(String(next)) < RETENTIONS.indexOf(String(current));

const mayBeDone = (error: unknown) =>
	error instanceof CliError && (["unknown_result", "no_answer"].includes(error.code) || error.status >= 500);

interface SettingsChange {
	project: string;
	/** What to ask, once it's known how they are. */
	requestFor: (current: Fields) => Promise<Fields> | Fields;
	/** The backup these settings come from. */
	backupId?: string;
}

export async function changeSettings(
	run: ActionRun,
	{ project, requestFor, backupId }: SettingsChange,
): Promise<Answer | null> {
	const current = await settingsOf(run, project);
	const request = await requestFor(current);
	const changes = settingsDiff(current, request);
	const input = { ...request, project };
	// With an approval, what it changes was already asked.
	if (changes.length === 0 && !run.text("approval")) {
		// Sent anyway: only the service knows that a name is misspelled.
		if (!run.flags["dry-run"]) await run.perform("settings.update", input);
		return { data: { settings: current, changed: false }, lines: ["It's already like that. Nothing to change."] };
	}
	const isRisky = losesOriginals(current.rawRetention, request.rawRetention);
	const plan = [
		`Change the settings of ${project}:`,
		...changes.map((change) => `  ${change}`),
		...(isRisky ? ["Original videos are kept for less time: the ones past the new limit are deleted."] : []),
	];
	if (!(await run.confirms({ plan, isRisky }))) return null;
	const backup = await saveBackup(run.io.env, {
		root: run.context.root,
		reason: `before changing the settings of ${project}`,
		files: new Map(),
		settings: { project, settings: current },
		isTentative: true,
	});
	const { id } = backup;
	const result = await run.perform("settings.update", input).catch(async (error: unknown) => {
		// Nothing changed, or not yet: many tries would push out the backups that matter.
		if (!mayBeDone(error)) await removeBackup(run.io.env, id);
		throw error;
	});
	await makeRoom(run.io.env, backup, backupId);
	return {
		data: { ...result, changed: true, backup: id },
		lines: [
			`The settings of ${project} are changed.`,
			`To put them back: devultur apply --backup ${id} --project ${project}`,
		],
	};
}
