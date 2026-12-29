// Command registry. A new command is a file in commands/ and an entry here.
import { applyCommand } from "./apply";
import { backupsCommand } from "./backups";
import { domainsCommand } from "./domains";
import { exportCommand } from "./export";
import { initCommand } from "./init";
import { keysCommand } from "./keys";
import { loginCommand, logoutCommand, whoamiCommand } from "./login";
import { mcpCommand } from "./mcp";
import { orgsCommand } from "./orgs";
import { projectsCommand } from "./projects";
import { settingsCommand } from "./settings";
import { syncCommand } from "./sync";
import type { Command } from "./types";
import { webhooksCommand } from "./webhooks";

export const COMMANDS: Command[] = [
	initCommand,
	loginCommand,
	logoutCommand,
	whoamiCommand,
	orgsCommand,
	projectsCommand,
	keysCommand,
	webhooksCommand,
	domainsCommand,
	settingsCommand,
	exportCommand,
	applyCommand,
	backupsCommand,
	mcpCommand,
	syncCommand,
];

export function findCommand(name: string): Command | undefined {
	return COMMANDS.find((command) => command.name === name);
}
