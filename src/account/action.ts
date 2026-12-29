// What the commands of a signed in terminal share: their flags, asking before a change, and answering people or programs.
import { type ParseArgsConfig, parseArgs } from "node:util";
import type { Command, CommandIo } from "../commands/types";
import { type InitTools, systemTools } from "../init/tools";
import { type AccountApi, CliError, signedInApi } from "./api";
import { ApprovalPending, perform } from "./operation";
import { readProjectFile } from "./project-file";
import { UsageError } from "./usage-error";

export const ExitCode = { DONE: 0, FAILED: 1, MISUSE: 2, WAITING: 3 } as const;

type FlagValue = string | boolean | undefined;
export type Flags = Record<string, FlagValue>;
type FlagOptions = NonNullable<ParseArgsConfig["options"]>;

export interface CommandContext {
	root: string;
	tools: InitTools;
}

const COMMON_FLAGS = { json: { type: "boolean" } } as const satisfies FlagOptions;
const CHANGE_FLAGS = {
	yes: { type: "boolean", short: "y" },
	"dry-run": { type: "boolean" },
	"no-wait": { type: "boolean" },
	approval: { type: "string" },
} as const satisfies FlagOptions;

export const CHANGE_HELP = `  --yes           Don't ask here. Needed without a terminal, as in a script or a coding agent
  --dry-run       Only say what it would do
  --no-wait       If it needs an approval in the browser, print the link and stop, with exit code 3
  --approval <id> Go on with an approval that was asked with --no-wait. Repeat the rest of the command
  --json          Answer in JSON, for programs`;
export const JSON_HELP = "  --json          Answer in JSON, for programs";

/** Names come from other people: without control characters, they can't move the cursor or hide a line. */
export const plain = (text: unknown) =>
	// biome-ignore lint/suspicious/noControlCharactersInRegex: removing them is the point
	String(text).replace(/[\u0000-\u001F\u007F-\u009F\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, "");

export interface Answer {
	/** For programs: `--json` prints it whole. */
	data: Record<string, unknown>;
	/** For people. */
	lines: string[];
}

export interface Change {
	/** What it will do, as a sentence. */
	plan: string[];
	/** Loses something that can't be recovered: pressing Enter doesn't accept it. */
	isRisky?: boolean;
}

export class ActionRun {
	/** What it said it would do, for the answer of a dry run. */
	plan: string[] = [];

	constructor(
		readonly io: CommandIo,
		readonly flags: Flags,
		readonly context: CommandContext,
		private readonly signedIn: AccountApi | null,
	) {}

	get api(): AccountApi {
		if (this.signedIn) return this.signedIn;
		throw new CliError("not_signed_in", "This needs a session. Run devultur login");
	}

	/** What isn't the answer. With `--json` it goes to stderr. */
	note = (line: string) => (this.flags.json ? this.io.error(line) : this.io.log(line));

	text(name: string): string | undefined {
		const value = this.flags[name];
		return typeof value === "string" ? value : undefined;
	}

	/** The one in `--project`, or the one this folder's devultur.json names. */
	async project(): Promise<string> {
		const slug = this.text("project") ?? (await readProjectFile(this.context.root))?.project;
		if (slug) return slug;
		throw new UsageError(`--project is missing: the project's slug, from devultur projects list`);
	}

	/** Without the secrets that are shown once: only `performForSecret` gives one, to save it. */
	async perform(operation: string, input: Record<string, unknown> = {}) {
		const { key: _key, secret: _secret, ...result } = await this.send(operation, input);
		return result;
	}

	/** `value` is missing when the service didn't create one. */
	async performForSecret(name: "key" | "secret", operation: string, input: Record<string, unknown>) {
		const { [name]: value, ...result } = await this.send(operation, input);
		return { value: typeof value === "string" ? value : null, result };
	}

	private async send(operation: string, input: Record<string, unknown>) {
		try {
			return await this.request(operation, input);
		} catch (error) {
			if (!(error instanceof CliError) || error.code !== "no_answer" || this.plan.length === 0) throw error;
			throw new CliError(error.code, `${error.message}. It may be done already: check before you run it again`);
		}
	}

	private request(operation: string, input: Record<string, unknown>) {
		return perform(
			this.api,
			{ operation, input },
			{
				approvalId: this.text("approval"),
				shouldWait: !this.flags["no-wait"],
				note: this.note,
				tools: this.context.tools,
			},
		);
	}

	/** Something the command needs to know first: never with the approval, which is for the change. */
	read(operation: string, input: Record<string, unknown> = {}) {
		return perform(this.api, { operation, input }, { shouldWait: false, note: this.note, tools: this.context.tools });
	}

	/** Says what it will do. `false`: only that was wanted. */
	announces(plan: string[]): boolean {
		this.plan = plan.map(plain);
		for (const line of this.plan) this.note(line);
		return !this.flags["dry-run"];
	}

	/** Says what will change and asks. `false`: only the plan was wanted. */
	async confirms({ plan, isRisky = false }: Change): Promise<boolean> {
		const { tools } = this.context;
		if (!this.announces(plan)) return false;
		if (this.flags.yes || this.flags.approval) return true;
		if (!tools.isInteractive) throw new UsageError("Nobody can answer here. Run it with --yes to go ahead.");
		if (await tools.confirm("\nGo ahead?", isRisky)) return true;
		throw new CliError("not_confirmed", "Nothing was changed.");
	}
}

export interface Action {
	/** Its arguments, in order. All of them are required. */
	positionals?: readonly string[];
	/** One more argument, which can be missing. */
	hasOptionalPositional?: boolean;
	flags?: FlagOptions;
	/** Works only with this computer's files: it doesn't need a session. */
	isLocal?: boolean;
	/** It changes something: takes `--yes`, `--dry-run`, `--no-wait` and `--approval`. */
	isChange?: boolean;
	/** `null`: a dry run, which already said its plan. */
	run(run: ActionRun, positionals: string[]): Promise<Answer | null>;
}

function parse(action: Action, args: string[]) {
	const { positionals: names = [], hasOptionalPositional = false, flags = {}, isChange } = action;
	const options = { ...COMMON_FLAGS, ...(isChange ? CHANGE_FLAGS : {}), ...flags };
	let parsed: { values: Record<string, unknown>; positionals: string[] };
	try {
		parsed = parseArgs({ args, options, allowPositionals: true });
	} catch (error) {
		throw new UsageError((error as Error).message);
	}
	const missing = names[parsed.positionals.length];
	if (missing) throw new UsageError(`<${missing}> is missing`);
	const empty = Object.entries(parsed.values).find(([, value]) => value === "")?.[0];
	// A script with an unset variable: ignoring it would do something wider than what was asked.
	if (empty) throw new UsageError(`--${empty} is empty`);
	const extra = parsed.positionals[names.length + (hasOptionalPositional ? 1 : 0)];
	if (extra !== undefined) throw new UsageError(`Unexpected argument: ${extra}`);
	return { flags: parsed.values as Flags, positionals: parsed.positionals };
}

const printJson = (io: CommandIo, data: unknown) => io.log(JSON.stringify(data, null, 2));

function reportPending({ approval }: ApprovalPending, isJson: boolean, io: CommandIo): number {
	if (isJson) printJson(io, { status: "approval_required", approval });
	else {
		if ("url" in approval) io.log(`This needs an approval in the browser:\n  ${approval.url}`);
		else io.log("It's still waiting for the approval in the browser.");
		io.log(`Then run the same command with --approval ${approval.id}`);
	}
	return ExitCode.WAITING;
}

function reportFailure(error: unknown, { isJson, usage }: { isJson: boolean; usage: string }, io: CommandIo): number {
	const message = error instanceof Error ? error.message : String(error);
	const isMisuse = error instanceof UsageError;
	if (isJson)
		printJson(io, { error: message, code: error instanceof CliError ? error.code : isMisuse ? "usage" : "failed" });
	else io.error(isMisuse ? `${message}\n\n${usage}` : plain(message));
	return isMisuse ? ExitCode.MISUSE : ExitCode.FAILED;
}

export async function runAction(
	action: Action,
	args: string[],
	{ io, usage, context }: { io: CommandIo; usage: string; context: CommandContext },
): Promise<number> {
	const isJson = args.includes("--json");
	try {
		const { flags, positionals } = parse(action, args);
		const run = new ActionRun(
			io,
			flags,
			context,
			await (action.isLocal ? signedInApi(io.env).catch(() => null) : signedInApi(io.env)),
		);
		const answer = await action.run(run, positionals);
		if (isJson) printJson(io, answer?.data ?? { status: "dry_run", plan: run.plan });
		else for (const line of answer?.lines ?? []) io.log(plain(line));
		return ExitCode.DONE;
	} catch (error) {
		if (error instanceof ApprovalPending) return reportPending(error, isJson, io);
		return reportFailure(error, { isJson, usage }, io);
	}
}

const systemContext = (): CommandContext => ({ root: process.cwd(), tools: systemTools });

type RunnableCommand = Command & {
	run(args: string[], io: CommandIo, context?: CommandContext): Promise<number>;
};

/** `devultur <name> …` */
export const commandWithAction = (about: Omit<Command, "run">, action: Action): RunnableCommand => ({
	...about,
	run: (args, io, context: CommandContext = systemContext()) =>
		runAction(action, args, { io, usage: about.usage, context }),
});

/** `devultur <name> <action> …` */
export function commandWithActions(
	{ name, summary, usage }: Omit<Command, "run">,
	actions: Record<string, Action>,
): RunnableCommand {
	return {
		name,
		summary,
		usage,
		async run([actionName = "", ...args], io, context: CommandContext = systemContext()) {
			const action = Object.hasOwn(actions, actionName) ? actions[actionName] : undefined;
			if (action) return runAction(action, args, { io, usage, context });
			const isUnnamed = !actionName || actionName.startsWith("-");
			const problem = new UsageError(isUnnamed ? "Say what to do" : `Unknown action: ${actionName}`);
			return reportFailure(problem, { isJson: [actionName, ...args].includes("--json"), usage }, io);
		},
	};
}
