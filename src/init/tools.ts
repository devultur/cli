// What `init` does outside the app's folder: running programs, opening the browser and asking. The tests replace it.
import { spawn } from "node:child_process";
import { release } from "node:os";
import { createInterface } from "node:readline/promises";

export interface RunOptions {
	cwd: string;
	/** It goes through stdin: any process of the machine sees a secret in the arguments. */
	input?: string;
	/** How long to wait for it. */
	timeoutMs?: number;
}

export interface RunResult {
	exitCode: number;
	/** Only what came out on stdout: a program that is asked for a value answers there. */
	stdout: string;
	/** Everything it wrote, in order: to tell why it failed. */
	output: string;
}

export interface InitTools {
	/** Runs a program. It never throws: if it doesn't exist its exit code is 127, and if it doesn't end in time, `TIMED_OUT`. */
	run(command: readonly string[], options: RunOptions): Promise<RunResult>;
	openUrl(url: string): void;
	/** A bare Enter says yes, except with `isRisky`. */
	confirm(question: string, isRisky?: boolean): Promise<boolean>;
	sleep(ms: number): Promise<void>;
	/** Is there someone who can answer? */
	isInteractive: boolean;
}

// On Windows package managers are `.cmd`, which Node only runs with a shell. What they get are fixed names, so they go
// in a single line with nothing to escape. git is an `.exe` and gets file names: it runs without a shell.
function start([program = "", ...args]: readonly string[], cwd: string) {
	const needsShell = process.platform === "win32" && program !== "git";
	// Since pnpm 11, `pnpm exec` first installs what is missing and says so on stdout, where the program answers.
	const env = { ...process.env, pnpm_config_verify_deps_before_run: "false" };
	return needsShell
		? spawn([program, ...args].join(" "), { cwd, env, shell: true })
		: spawn(program, args, { cwd, env });
}

/** The exit code of a program that didn't end in time. */
const TIMED_OUT = 124;

/** Installing packages can take several minutes. */
const TIMEOUT_MS = 15 * 60_000;

function run(command: readonly string[], { cwd, input, timeoutMs = TIMEOUT_MS }: RunOptions): Promise<RunResult> {
	return new Promise((resolve) => {
		const child = start(command, cwd);
		let stdout = "";
		let output = "";
		const timer = setTimeout(() => {
			child.kill();
			// What the program opened may still be alive, and its output with it.
			for (const stream of [child.stdin, child.stdout, child.stderr]) stream.destroy();
			child.unref();
			resolve({ exitCode: TIMED_OUT, stdout, output: `${output}\nIt didn't finish in time, and it was stopped.` });
		}, timeoutMs);
		const finish = (result: RunResult) => {
			clearTimeout(timer);
			resolve(result);
		};
		child.stdout.on("data", (chunk: Buffer) => {
			stdout += chunk.toString("utf8");
			output += chunk.toString("utf8");
		});
		child.stderr.on("data", (chunk: Buffer) => {
			output += chunk.toString("utf8");
		});
		child.on("error", (error: NodeJS.ErrnoException) => {
			const isMissing = error.code === "ENOENT";
			const output = isMissing ? `${command[0]} isn't installed, or this terminal can't find it.` : error.message;
			finish({ exitCode: 127, stdout: "", output });
		});
		child.on("close", (code) => finish({ exitCode: code ?? 1, stdout, output }));
		// The program may end without reading its input.
		child.stdin.on("error", () => {});
		child.stdin.end(input ?? "");
	});
}

function openerOf(url: string): [string, string[]] {
	if (process.platform === "darwin") return ["open", [url]];
	const isWindows = process.platform === "win32" || release().toLowerCase().includes("microsoft");
	// `rundll32` doesn't go through `cmd`, which would cut the link at an `&`. On WSL it opens the Windows browser.
	if (isWindows) return ["rundll32.exe", ["url.dll,FileProtocolHandler", url]];
	return ["xdg-open", [url]];
}

/** Only Enter or a yes: "q" or "cancel" aren't a yes. */
export const isYes = (answer: string, isRisky: boolean): boolean =>
	(isRisky ? /^y(es)?$/i : /^(y(es)?)?$/i).test(answer.trim());

export const systemTools: InitTools = {
	run,
	openUrl(url) {
		if (!url.startsWith("https://")) return;
		const [program, args] = openerOf(url);
		const child = spawn(program, args, { stdio: "ignore", detached: true });
		// Without a browser (SSH, a container): the link is already printed.
		child.on("error", () => {});
		child.unref();
	},
	async confirm(question, isRisky = false) {
		const prompt = createInterface({ input: process.stdin, output: process.stderr });
		const answer = await prompt.question(`${question} ${isRisky ? "(y/N)" : "(Y/n)"} `).finally(() => prompt.close());
		return isYes(answer, isRisky);
	},
	sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
	isInteractive: Boolean(process.stdin.isTTY && process.stdout.isTTY),
};
