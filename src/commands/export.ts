// `devultur export`: writes devultur.json with the project's settings.
import { join } from "node:path";
import { type Action, CHANGE_HELP, commandWithAction } from "../account/action";
import { saveBackup } from "../account/backups";
import { PROJECT_FILE, printProjectFile, readProjectFile } from "../account/project-file";
import { replaceFile } from "../account/safe-write";
import { settingsOf } from "../account/settings-change";

const USAGE = `Usage: devultur export [options]

Writes ${PROJECT_FILE} in this folder: which project the app uses and the project's settings. It has no keys and no other
secrets, so it can go in your repository. devultur apply takes those settings to another project.

Options:
  --project <slug>        The project. Default: the one ${PROJECT_FILE} already names
${CHANGE_HELP}`;

const exportSettings: Action = {
	isChange: true,
	flags: { project: { type: "string" } },
	async run(run) {
		const project = await run.project();
		const { root } = run.context;
		const before = await readProjectFile(root);
		const file = { project, settings: await settingsOf(run, project) };
		const text = printProjectFile(file);
		const data = { file: PROJECT_FILE, ...file };
		if (before && printProjectFile(before) === text) return { data, lines: [`${PROJECT_FILE} is already up to date.`] };
		const plan = `${before ? "Replace" : "Create"} ${PROJECT_FILE} with the settings of ${project}.`;
		if (!(await run.confirms({ plan: [plan] }))) return null;
		// It may have been edited by hand.
		if (before?.project && before.settings) {
			const settings = { project: before.project, settings: before.settings };
			await saveBackup(run.io.env, { root, reason: `before replacing ${PROJECT_FILE}`, files: new Map(), settings });
		}
		// It goes in the repository, and has no secrets.
		await replaceFile(join(root, PROJECT_FILE), text, before ? {} : { mode: 0o644 });
		return { data, lines: [`The settings of ${project} are in ${PROJECT_FILE}.`] };
	},
};

export const exportCommand = commandWithAction(
	{ name: "export", summary: `Write ${PROJECT_FILE} with a project's settings`, usage: USAGE },
	exportSettings,
);
