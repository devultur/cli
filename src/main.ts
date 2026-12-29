// CLI dispatch: `--version`, `--help` and `devultur <command> …`. Importing it has no effects (the tests check it);
// the entrypoint with the shebang is cli.ts.
import { COMMANDS, findCommand } from "./commands";
import type { CommandIo } from "./commands/types";

export function generalHelp(version: string): string {
	const commandLines = COMMANDS.map((command) => `  ${command.name.padEnd(10)} ${command.summary}`).join("\n");
	return `devultur ${version}

Usage: devultur <command> [options]

Commands:
${commandLines}

Options:
  --version   Print the version
  --help      Print this help (or \`devultur <command> --help\`)`;
}

export async function main(argv: string[], io: CommandIo, version: string): Promise<number> {
	const [commandName, ...args] = argv;
	if (commandName === "--version" || commandName === "-v") {
		io.log(version);
		return 0;
	}
	if (!commandName || commandName === "--help" || commandName === "-h" || commandName === "help") {
		io.log(generalHelp(version));
		return 0;
	}
	const command = findCommand(commandName);
	if (!command) {
		io.error(`Unknown command: ${commandName}\n\n${generalHelp(version)}`);
		return 2;
	}
	if (args.includes("--help") || args.includes("-h")) {
		io.log(command.usage);
		return 0;
	}
	return command.run(args, io);
}
