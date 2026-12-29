// `devultur backups list | create | restore`: copies of the env files and of the settings, outside the repository.
import { type Action, CHANGE_HELP, commandWithActions } from "../account/action";
import { CliError } from "../account/api";
import { type Backup, envFilesOf, findBackup, listBackups, saveBackup } from "../account/backups";
import { backUpEnvFiles } from "../account/env-value";
import { planRestore, prepareRestored, writeRestored } from "../account/restore";
import { settingsOf } from "../account/settings-change";

const USAGE = `Usage: devultur backups <action> [options]

Actions:
  list                    The backups in this computer, from the newest
  create                  Copy this folder's env files, those that aren't in git
  restore <id>            Put the env files of a backup in this folder

Options:
  --project <slug>        create: also keep the settings of that project. It needs devultur login
  --with-keys             restore: in another folder, keep the Devultur keys too. Without it they're left empty, so that
                          each app has its own: create them with devultur keys create. The ones it has stay
${CHANGE_HELP}

They're in devultur/backups, in your configuration folder (~/.config), readable only by you. The other commands also make one
after they save a key and before they change settings. The last 20 of those stay for each folder.`;

const describe = ({ id, createdAt, folder, reason, files, project }: Backup) =>
	[
		`${id}  ${new Date(createdAt).toISOString().slice(0, 16).replace("T", " ")} UTC  ${folder}`,
		`  ${[...files, ...(project ? [`settings of ${project}`] : [])].join(", ")}${reason ? `  (${reason})` : ""}`,
	].join("");

const list: Action = {
	isLocal: true,
	async run(run) {
		const backups = await listBackups(run.io.env);
		return { data: { backups }, lines: backups.length > 0 ? backups.map(describe) : ["There are no backups yet."] };
	},
};

const create: Action = {
	isLocal: true,
	isChange: true,
	flags: { project: { type: "string" } },
	async run(run) {
		const { root, tools } = run.context;
		const files = await envFilesOf(root, tools);
		const project = run.text("project");
		const settings = project ? { project, settings: await settingsOf(run, project) } : null;
		if (files.size === 0 && !settings)
			throw new CliError("nothing_to_back_up", "This folder has no env files out of git");
		const names = [...files.keys(), ...(project ? [`the settings of ${project}`] : [])];
		// A copy loses nothing: there's nothing to ask.
		if (!run.announces([`Copy ${names.join(", ")}.`])) return null;
		const backup = await saveBackup(run.io.env, { root, reason: null, files, settings });
		return { data: { backup }, lines: [`Saved ${describe(backup)}`] };
	},
};

const restore: Action = {
	positionals: ["id"],
	isLocal: true,
	isChange: true,
	flags: { "with-keys": { type: "boolean" } },
	async run(run, [id = ""]) {
		const { io, context } = run;
		const place = { context, env: io.env };
		const backup = await findBackup(io.env, id);
		if (backup.files.length === 0) {
			throw new CliError("no_env_files", `This backup only has settings. Use them with devultur apply --backup ${id}`);
		}
		const isWithKeys = Boolean(run.flags["with-keys"]);
		const { files, isAnotherApp, ownVariables, warnings } = await planRestore(place, backup, { isWithKeys });
		const names = files.map(({ name }) => name);
		if (files.length === 0) return { data: { restored: [] }, lines: ["These files are already like that."] };
		const replaced = files.filter(({ current }) => current !== null).map(({ name }) => name);
		const plan = [
			`Write ${names.join(", ")} from the backup of ${backup.folder}.`,
			...(replaced.length > 0 ? [`${replaced.join(", ")} will be replaced. A backup is made first.`] : []),
			...(isAnotherApp && !isWithKeys ? ["Without its Devultur keys: this is another folder."] : []),
			...(ownVariables.length > 0 ? [`${ownVariables.join(", ")} stays as it is in this folder.`] : []),
			...warnings,
		];
		if (!(await run.confirms({ plan, isRisky: replaced.length > 0 }))) return null;
		const targets = await prepareRestored(context, files);
		// Right before writing: a file may have appeared since the plan.
		const previous = await backUpEnvFiles(place, { reason: `before restoring ${id}`, also: names, inUse: id });
		const unsaved = replaced.filter((name) => !previous?.files.includes(name));
		if (unsaved.length > 0) {
			throw new CliError("no_backup", `${unsaved.join(", ")} couldn't be copied first. Nothing was changed.`);
		}
		const where = previous ? [`What was there is in the backup ${previous.id}.`] : [];
		await writeRestored(io.env, targets).catch((error: Error) => {
			throw new Error([error.message, ...where].join("\n"));
		});
		return {
			data: { restored: names, previous: previous?.id ?? null },
			lines: [`Restored ${names.join(", ")}.`, ...where],
		};
	},
};

export const backupsCommand = commandWithActions(
	{ name: "backups", summary: "Copy an app's env files, and put them back", usage: USAGE },
	{ list, create, restore },
);
