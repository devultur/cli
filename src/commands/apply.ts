// `devultur apply`: leaves a project with the settings of devultur.json, or of a backup.
import { type Action, type ActionRun, CHANGE_HELP, commandWithAction } from "../account/action";
import { findBackup, readBackupSettings } from "../account/backups";
import { PROJECT_FILE, type ProjectFile, readProjectFile, requestToMatch } from "../account/project-file";
import { changeSettings } from "../account/settings-change";
import { UsageError } from "../account/usage-error";

const USAGE = `Usage: devultur apply [options]

Leaves a project with the settings in ${PROJECT_FILE}, which devultur export writes. Rules that the project has and the file
doesn't are removed. A part the file leaves out, like "captions", isn't touched. It says every change before it does it.

Options:
  --project <slug>        The project to change. Default: the one ${PROJECT_FILE} names, or with
                          --backup, the one the backup came from
  --backup <id>           Use the settings of a backup instead. devultur backups list shows them
${CHANGE_HELP}`;

async function sourceOf(run: ActionRun): Promise<ProjectFile> {
	const backup = run.text("backup");
	if (backup !== undefined) return readBackupSettings(run.io.env, await findBackup(run.io.env, backup));
	const file = await readProjectFile(run.context.root);
	if (file) return file;
	throw new UsageError(`There's no ${PROJECT_FILE} in this folder. devultur export writes it`);
}

const apply: Action = {
	isChange: true,
	flags: { project: { type: "string" }, backup: { type: "string" } },
	async run(run) {
		const { project: named, settings } = await sourceOf(run);
		if (!settings) throw new UsageError(`${PROJECT_FILE} has no "settings"`);
		// Those of a backup go back to where they came from, whatever this folder's file says.
		const project = run.text("project") ?? named ?? (await run.project());
		return changeSettings(run, {
			project,
			requestFor: (current) => requestToMatch(current, settings),
			backupId: run.text("backup"),
		});
	},
};

export const applyCommand = commandWithAction(
	{ name: "apply", summary: `Leave a project with the settings of ${PROJECT_FILE}`, usage: USAGE },
	apply,
);
