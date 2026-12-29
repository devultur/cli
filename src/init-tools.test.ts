import { tmpdir } from "node:os";
import { afterEach, expect, it, vi } from "vitest";
import { isYes, systemTools } from "./init/tools";

const run = (script: string, input?: string) =>
	systemTools.run([process.execPath, "-e", script], { cwd: tmpdir(), ...(input ? { input } : {}) });

afterEach(() => void vi.useRealTimers());

it("tells what a program answered from what it warned about", async () => {
	const answered = await run('console.error("careful"); console.log("the value"); process.exitCode = 3');
	expect(answered).toMatchObject({ exitCode: 3, stdout: "the value\n" });
	expect(answered.output).toContain("careful");
	expect(answered.output).toContain("the value");
});

it("passes a secret through stdin, and survives a program that doesn't read it", async () => {
	expect((await run("process.stdin.pipe(process.stdout)", "the secret")).stdout).toBe("the secret");
	expect((await run("process.exit(0)", "x".repeat(1_000_000))).exitCode).toBe(0);
});

it("stops waiting for a program that doesn't end, also when it left another one open", async () => {
	const child =
		'require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 8000)"], { stdio: "inherit" })';
	const script = `console.log("the value"); ${child}; setTimeout(() => {}, 8_000)`;
	const startedAt = performance.now();
	const late = await systemTools.run([process.execPath, "-e", script], { cwd: tmpdir(), timeoutMs: 1_200 });
	expect(performance.now() - startedAt).toBeLessThan(5_000);
	expect(late).toMatchObject({ exitCode: 124, stdout: "the value\n" });
	expect(late.output).toContain("It didn't finish in time");
});

it("stops a program that doesn't end", async () => {
	const script = "console.log(process.pid); setTimeout(() => {}, 20_000)";
	const { stdout } = await systemTools.run([process.execPath, "-e", script], { cwd: tmpdir(), timeoutMs: 1_200 });
	const isRunning = () => {
		try {
			return process.kill(Number(stdout), 0);
		} catch {
			return false;
		}
	};
	expect(Number(stdout)).toBeGreaterThan(1);
	await vi.waitFor(() => expect(isRunning()).toBe(false), { timeout: 5_000 });
});

it("gives a program that installs packages a quarter of an hour", async () => {
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	const results: number[] = [];
	const late = systemTools
		.run([process.execPath, "-e", "setTimeout(() => {}, 20_000)"], { cwd: tmpdir() })
		.then(({ exitCode }) => results.push(exitCode));
	await vi.advanceTimersByTimeAsync(15 * 60_000 - 1);
	expect(results).toEqual([]);
	await vi.advanceTimersByTimeAsync(1);
	await late;
	expect(results).toEqual([124]);
});

it("doesn't let pnpm install anything before it runs a program", async () => {
	expect((await run("console.log(process.env.pnpm_config_verify_deps_before_run)")).stdout).toBe("false\n");
});

it("doesn't throw when there's no such program", async () => {
	const missing = await systemTools.run(["devultur-no-such-program"], { cwd: tmpdir() });
	expect(missing).toMatchObject({ exitCode: 127, stdout: "" });
	expect(missing.output).toBe("devultur-no-such-program isn't installed, or this terminal can't find it.");
});

it("only takes a yes as a yes", () => {
	for (const answer of ["", "y", " YES "]) expect(isYes(answer, false)).toBe(true);
	for (const answer of ["n", "q", "cancel", "yikes"]) expect(isYes(answer, false)).toBe(false);
	expect([isYes("", true), isYes("y", true)]).toEqual([false, true]);
});
