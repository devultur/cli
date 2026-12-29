// Contract of a CLI command. `devultur <name> …` looks the command up in the registry (commands/index.ts): adding one is
// a new file and a line in the registry.

export interface CommandIo {
	env: Record<string, string | undefined>;
	log: (line: string) => void;
	error: (line: string) => void;
	/** The one of this package. */
	version?: string;
}

export interface Command {
	name: string;
	summary: string;
	usage: string;
	/** Returns the exit code (0 = success). */
	run(args: string[], io: CommandIo): Promise<number>;
}
