// `devultur login`, `logout` and `whoami`: the session of this terminal in the person's account.
import { type Action, type CommandContext, commandWithAction, ExitCode, JSON_HELP, plain } from "../account/action";
import { AccountApi, apiUrlOf, CliError, type SessionOwner } from "../account/api";
import { forgetSession, readSession, saveSession } from "../account/session-store";
import { deviceName } from "../init/device";
import { openSession } from "../init/login";
import { systemTools } from "../init/tools";
import type { Command, CommandIo } from "./types";

const LOGIN_USAGE = `Usage: devultur login

Signs this terminal in to your Devultur account, for 30 days. It prints a link to approve it in the browser, where you
also choose if deleting projects and other sensitive changes need your approval each time.

A coding agent in this terminal can then work on your projects with your permissions. Close the session any time with
devultur logout, or in the Terminals list of your account.`;

const LOGOUT_USAGE = `Usage: devultur logout

Closes this terminal's session.`;

const WHOAMI_USAGE = `Usage: devultur whoami [--json]

Says whose account this terminal is signed in to.

Options:
${JSON_HELP}`;

const day = (time: number) => new Date(time).toISOString().slice(0, 10);

function describeOwner({ user, expiresAt, skipsApprovals }: SessionOwner): string[] {
	return [
		`Signed in as ${plain(user.name)} (${plain(user.email)}) until ${day(expiresAt)}.`,
		skipsApprovals
			? "Sensitive changes don't ask for your approval in the browser."
			: "Sensitive changes wait for your approval in the browser.",
	];
}

/** The owner of the saved session, or `null` if there's none that still works. */
async function currentOwner(env: CommandIo["env"], apiUrl: string): Promise<SessionOwner | null> {
	const session = await readSession(env, apiUrl);
	if (!session) return null;
	return new AccountApi(apiUrl, session.token).owner().catch((error: unknown) => {
		if (error instanceof CliError && error.code === "invalid_cli_session") return null;
		throw error;
	});
}

async function logIn(io: CommandIo, { tools }: Pick<CommandContext, "tools">): Promise<void> {
	const apiUrl = apiUrlOf(io.env);
	const owner = await currentOwner(io.env, apiUrl);
	if (owner) {
		for (const line of describeOwner(owner)) io.log(line);
		io.log("To use another account, run devultur logout first.");
		return;
	}
	const { session } = await openSession({ apiUrl, deviceName: deviceName(), log: io.log, tools });
	const api = new AccountApi(apiUrl, session.token);
	try {
		await saveSession(io.env, apiUrl, session);
	} catch (error) {
		// Nobody would have it, and it would stay open for 30 days.
		await api.close().catch(() => {});
		throw error;
	}
	for (const line of describeOwner(await api.owner())) io.log(line);
}

async function logOut(io: CommandIo): Promise<void> {
	const apiUrl = apiUrlOf(io.env);
	const session = await readSession(io.env, apiUrl);
	if (!session) return io.log("This terminal isn't signed in.");
	await new AccountApi(apiUrl, session.token).close().catch((error: unknown) => {
		// It had already ended. With any other failure the session stays saved, to try again.
		if (!(error instanceof CliError && error.code === "invalid_cli_session")) throw error;
	});
	await forgetSession(io.env, apiUrl);
	io.log("This terminal's session is closed.");
}

type TerminalCommand = Command & {
	run(args: string[], io: CommandIo, context?: Pick<CommandContext, "tools">): Promise<number>;
};

function simpleCommand(
	about: Omit<Command, "run">,
	work: (io: CommandIo, context: Pick<CommandContext, "tools">) => Promise<void>,
): TerminalCommand {
	return {
		...about,
		async run(args, io, context: Pick<CommandContext, "tools"> = { tools: systemTools }) {
			if (args.length > 0) {
				io.error(`Unexpected argument: ${args[0]}\n\n${about.usage}`);
				return ExitCode.MISUSE;
			}
			try {
				await work(io, context);
				return ExitCode.DONE;
			} catch (error) {
				io.error(plain(error instanceof Error ? error.message : error));
				return ExitCode.FAILED;
			}
		},
	};
}

export const loginCommand = simpleCommand(
	{ name: "login", summary: "Sign this terminal in to your account, to manage projects from it", usage: LOGIN_USAGE },
	logIn,
);
export const logoutCommand = simpleCommand(
	{ name: "logout", summary: "Close this terminal's session", usage: LOGOUT_USAGE },
	logOut,
);

const whoami: Action = {
	async run({ api }) {
		const owner = await api.owner();
		return { data: { ...owner }, lines: describeOwner(owner) };
	},
};

export const whoamiCommand = commandWithAction(
	{ name: "whoami", summary: "Say whose account this terminal is signed in to", usage: WHOAMI_USAGE },
	whoami,
);
