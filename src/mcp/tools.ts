// The tools of `devultur mcp`. Each one runs a command of this CLI, so that both do the same.

import type { CommandContext } from "../account/action";
import { applyCommand } from "../commands/apply";
import { backupsCommand } from "../commands/backups";
import { domainsCommand } from "../commands/domains";
import { exportCommand } from "../commands/export";
import { keysCommand } from "../commands/keys";
import { whoamiCommand } from "../commands/login";
import { orgsCommand } from "../commands/orgs";
import { projectsCommand } from "../commands/projects";
import { settingsCommand } from "../commands/settings";
import type { Command, CommandIo } from "../commands/types";
import { webhooksCommand } from "../commands/webhooks";

type RunnableCommand = Command & { run(args: string[], io: CommandIo, context?: CommandContext): Promise<number> };

interface Param {
	type: "string" | "boolean" | "object" | "array";
	description: string;
	isRequired?: boolean;
	/** How the command takes it. By default, a flag with the name of the parameter. */
	toArgs?: (value: unknown) => string[];
	/** It's an argument of the command, and not a flag. */
	isPositional?: boolean;
}

export interface Tool {
	name: string;
	description: string;
	command: RunnableCommand;
	action?: string;
	params?: Record<string, Param>;
	/** `read` changes nothing. `destroy` loses something. */
	effect: "read" | "change" | "destroy";
}

const flag = (name: string) => (value: unknown) => [`--${name}=${String(value)}`];
const onOff = (name: string) => (value: unknown) => [`--${name}=${value ? "on" : "off"}`];
/** A flag without a value: naming it as `false` is like not naming it. */
const toggle = (name: string) => (value: unknown) => (value ? [`--${name}`] : []);

const project: Param = {
	type: "string",
	description: "The project's slug. Without it, the one in the folder's devultur.json",
};
const hostname: Param = {
	type: "string",
	description: "Like media.example.com",
	isRequired: true,
	isPositional: true,
};
const isLive: Param = {
	type: "boolean",
	description: "The production one. Without it, the one for tests",
	toArgs: toggle("live"),
};
const secretFile = {
	file: {
		type: "string",
		description: "The env file, from the folder. Without it, the one the app reads. The secret is never in the answer",
	},
	variable: { type: "string", description: "The name of the variable", toArgs: flag("var") },
} as const satisfies Record<string, Param>;

export const TOOLS: readonly Tool[] = [
	{
		name: "whoami",
		description: "Whose Devultur account this computer is signed in to, and if sensitive changes wait for approval.",
		command: whoamiCommand,
		effect: "read",
	},
	{
		name: "list_organizations",
		description: "The organizations the person belongs to.",
		command: orgsCommand,
		action: "list",
		effect: "read",
	},
	{
		name: "list_projects",
		description: "The person's projects.",
		command: projectsCommand,
		action: "list",
		params: { organization: { type: "string", description: "Only those of this one", toArgs: flag("org") } },
		effect: "read",
	},
	{
		name: "create_project",
		description: "Create a project, without API keys. Ask the person if its private files should be stored encrypted.",
		command: projectsCommand,
		action: "create",
		params: {
			name: { type: "string", description: "Its name", isRequired: true, isPositional: true },
			encrypt: {
				type: "boolean",
				description: "Whether its private files are stored encrypted",
				isRequired: true,
				toArgs: (value) => [value ? "--encrypt" : "--no-encrypt"],
			},
			organization: {
				type: "string",
				description: "The organization's slug. Needed if the person is in more than one",
				toArgs: flag("org"),
			},
			slug: { type: "string", description: "Its address. Without it, from its name" },
		},
		effect: "change",
	},
	{
		name: "delete_project",
		description: "Delete a project and all its files. It can't be undone.",
		command: projectsCommand,
		action: "delete",
		params: { project: { type: "string", description: "Its slug", isRequired: true, isPositional: true } },
		effect: "destroy",
	},
	{
		name: "list_keys",
		description: "A project's API keys, without their secrets.",
		command: keysCommand,
		action: "list",
		params: { project },
		effect: "read",
	},
	{
		name: "create_key",
		description: "Create an API key and save it in an env file of the folder, out of git.",
		command: keysCommand,
		action: "create",
		params: {
			name: { type: "string", description: "Its name", isRequired: true, isPositional: true },
			project,
			live: isLive,
			scopes: {
				type: "array",
				description: "What it can do. Without it, what an app that uploads and shows files needs",
				toArgs: (value) => [`--scopes=${(value as unknown[]).join(",")}`],
			},
			pathPrefix: { type: "string", description: "Only for files under this path", toArgs: flag("path-prefix") },
			...secretFile,
		},
		effect: "change",
	},
	{
		name: "revoke_key",
		description: "Revoke an API key: what uses it stops working.",
		command: keysCommand,
		action: "revoke",
		params: { name: { type: "string", description: "Its name", isRequired: true, isPositional: true }, project },
		effect: "destroy",
	},
	{
		name: "get_webhook",
		description: "Where a project sends its events.",
		command: webhooksCommand,
		action: "get",
		params: { project, live: isLive },
		effect: "read",
	},
	{
		name: "set_webhook",
		description:
			"Send a project's events to an address, or change which ones it gets. The secret of a new webhook is saved in an env file of the folder, out of git.",
		command: webhooksCommand,
		action: "set",
		params: {
			url: { type: "string", description: "The address", isRequired: true, isPositional: true },
			project,
			live: isLive,
			fileEvents: {
				type: "boolean",
				description: "Also when a file is deleted or replaced, or its lock changes",
				toArgs: onOff("file-events"),
			},
			downloadEvents: {
				type: "boolean",
				description: "Also when somebody uses a download link",
				toArgs: onOff("download-events"),
			},
			...secretFile,
		},
		effect: "destroy",
	},
	{
		name: "remove_webhook",
		description: "Stop sending a project's events. The webhook's secret stops working.",
		command: webhooksCommand,
		action: "remove",
		params: { project, live: isLive },
		effect: "destroy",
	},
	{
		name: "list_domains",
		description: "A project's own domains, with the DNS records each one needs.",
		command: domainsCommand,
		action: "list",
		params: { project },
		effect: "read",
	},
	{
		name: "add_domain",
		description:
			"Connect a subdomain to a project, and get the DNS records the person has to create. If the project has no main domain, its links use this one once it works. Over the ones in the plan, it's charged every month.",
		command: domainsCommand,
		action: "add",
		params: { hostname, project },
		effect: "change",
	},
	{
		name: "check_domain",
		description: "Check a domain's DNS and certificate now.",
		command: domainsCommand,
		action: "check",
		params: { hostname, project },
		effect: "read",
	},
	{
		name: "set_primary_domain",
		description: "Use a domain in the links that Devultur creates for a project.",
		command: domainsCommand,
		action: "primary",
		params: { hostname, project },
		effect: "change",
	},
	{
		name: "remove_domain",
		description: "Remove a domain. The links published with it stop working right away.",
		command: domainsCommand,
		action: "remove",
		params: { hostname, project },
		effect: "destroy",
	},
	{
		name: "get_settings",
		description: "A project's settings: security, upload rules, captions and how long original videos are kept.",
		command: settingsCommand,
		action: "get",
		params: { project },
		effect: "read",
	},
	{
		name: "change_settings",
		description:
			"Change the settings you name, with the shape that get_settings answers. The rest stay as they are, and null removes a rule.",
		command: settingsCommand,
		action: "set",
		params: {
			settings: {
				type: "object",
				description: 'For example {"upload":{"image":{"maxSizeBytes":10000000}}}',
				isRequired: true,
				isPositional: true,
			},
			project,
		},
		effect: "destroy",
	},
	{
		name: "export_settings",
		description:
			"Write devultur.json in the folder, replacing the one there is, with the project's settings and no secrets, to use in another project.",
		command: exportCommand,
		params: { project },
		effect: "destroy",
	},
	{
		name: "apply_settings",
		description:
			"Leave a project with the settings of the folder's devultur.json, or of a backup. Rules the file doesn't have are removed.",
		command: applyCommand,
		params: {
			project: {
				type: "string",
				description:
					"The project to change. Without it, the one in devultur.json, or with a backup, the one it came from",
			},
			backup: { type: "string", description: "The id of a backup, instead of the file" },
		},
		effect: "destroy",
	},
	{
		name: "list_backups",
		description: "The backups of env files and settings in this computer.",
		command: backupsCommand,
		action: "list",
		effect: "read",
	},
	{
		name: "create_backup",
		description:
			"Copy the folder's env files that aren't in git, outside the repository. Their values aren't in the answer.",
		command: backupsCommand,
		action: "create",
		params: {
			project: { type: "string", description: "Also keep the settings of this project" },
		},
		effect: "change",
	},
	{
		name: "restore_backup",
		description:
			"Put the env files of a backup in the folder. In another folder than theirs, the Devultur keys are left empty: create new ones with create_key.",
		command: backupsCommand,
		action: "restore",
		params: {
			id: { type: "string", description: "The backup's id, from list_backups", isRequired: true, isPositional: true },
			withKeys: {
				type: "boolean",
				description: "Also copy the Devultur keys to another folder",
				toArgs: toggle("with-keys"),
			},
		},
		effect: "destroy",
	},
];

const FOLDER: Param = {
	type: "string",
	description: "The app's folder, as an absolute path. Without it, the one this server started in",
};
const CHANGE_PARAMS: Record<string, Param> = {
	dryRun: { type: "boolean", description: "Only say what it would do", toArgs: toggle("dry-run") },
	approvalId: {
		type: "string",
		description:
			"After an answer with approval_required, once the person approved it: call the same tool with the same arguments and this id",
		toArgs: flag("approval"),
	},
};

const asks = ({ effect }: Tool) => effect !== "read";

const paramsOf = (tool: Tool): Record<string, Param> => ({
	...tool.params,
	...(asks(tool) ? CHANGE_PARAMS : {}),
});

/** As `tools/list` answers it. */
export function describeTool(tool: Tool) {
	const params = { ...paramsOf(tool), folder: FOLDER };
	const properties = Object.fromEntries(
		Object.entries(params).map(([name, { type, description }]) => [
			name,
			{ type, description, ...(type === "array" && { items: { type: "string" } }) },
		]),
	);
	const required = Object.keys(params).filter((name) => params[name as keyof typeof params]?.isRequired);
	return {
		name: tool.name,
		description: tool.description,
		inputSchema: { type: "object", properties, required, additionalProperties: false },
		annotations: { readOnlyHint: tool.effect === "read", destructiveHint: tool.effect === "destroy" },
	};
}

const typeOf = (value: unknown) => (Array.isArray(value) ? "array" : value === null ? "null" : typeof value);

/** The arguments of the command, or what's wrong in the input. */
export function argsFor(tool: Tool, input: Record<string, unknown>): string[] | { error: string } {
	const params = paramsOf(tool);
	const flags: string[] = [];
	const positionals: string[] = [];
	for (const name of Object.keys(input)) {
		if (name !== "folder" && !Object.hasOwn(params, name)) return { error: `Unknown argument: ${name}` };
	}
	for (const [name, { type, isRequired, isPositional, toArgs = flag(name) }] of Object.entries(params)) {
		const value = input[name];
		if (value === undefined) {
			if (isRequired) return { error: `${name} is missing` };
			continue;
		}
		if (typeOf(value) !== type) return { error: `${name} has to be ${type}` };
		if (isPositional) positionals.push(type === "object" ? JSON.stringify(value) : String(value));
		else flags.push(...toArgs(value));
	}
	// The client asks the person before it calls a tool, and nobody can answer here.
	const always = asks(tool) ? ["--json", "--yes", "--no-wait"] : ["--json"];
	// After `--`, a name that starts with a dash is still a name.
	return [...(tool.action ? [tool.action] : []), ...always, ...flags, "--", ...positionals];
}
