// Does one operation. When it needs the person's approval, it shows the link, waits for the answer and goes on.
import type { InitTools } from "../init/tools";
import { type AccountApi, type Approval, CliError, type RunAnswer, type RunRequest } from "./api";

const POLL_MS = 3_000;
const DEFAULT_RETRY_SECONDS = 60;
const RATE_LIMITED = 429;
const SERVER_ERROR = 500;
/** The service says when an approval expires, after 15 minutes. This stops the wait if it no longer answers. */
const GIVE_UP_MS = 20 * 60_000;

/** The person has to answer, and nobody is waiting here: the same command goes on with `--approval <id>`. */
export class ApprovalPending extends Error {
	constructor(readonly approval: Approval | { id: string }) {
		super("Waiting for approval");
	}
}

const REFUSALS = {
	denied: ["approval_denied", "It was refused in the browser. Nothing was changed."],
	expired: [
		"approval_expired",
		"The approval expired or was already used. Check that it isn't done before you run the command again.",
	],
	outdated: [
		"approval_outdated",
		"The project changed after this was asked, so it wasn't done. Run the command again.",
	],
} as const;

export interface OperationOptions {
	/** An approval asked before with `shouldWait: false`. */
	approvalId?: string;
	shouldWait: boolean;
	note: (line: string) => void;
	tools: Pick<InitTools, "openUrl" | "sleep">;
}

type PollAnswer = RunAnswer | { status: "unanswered"; waitMs: number; isLost: boolean };

/** What it answers. A short outage doesn't lose the approval. */
async function askAgain(api: AccountApi, request: RunRequest): Promise<PollAnswer> {
	try {
		return await api.run(request);
	} catch (error) {
		if (!(error instanceof CliError)) throw error;
		const { status, retryAfterSeconds } = error;
		if (status === RATE_LIMITED) {
			return { status: "unanswered", waitMs: (retryAfterSeconds ?? DEFAULT_RETRY_SECONDS) * 1_000, isLost: false };
		}
		if (status === 0 || status >= SERVER_ERROR) return { status: "unanswered", waitMs: POLL_MS, isLost: true };
		throw error;
	}
}

function resultOf(answer: RunAnswer): Record<string, unknown> | null {
	if (answer.status === "done") return answer.result;
	if (answer.status === "waiting" || answer.status === "approval_required") return null;
	const [code, message] = REFUSALS[answer.status];
	throw new CliError(code, message);
}

const unknownResult = () =>
	new CliError(
		"unknown_result",
		"The connection failed while this was being done, so it may be done already. Check before you run it again.",
	);

async function waitForAnswer(api: AccountApi, request: RunRequest, { tools }: OperationOptions) {
	const givesUpAt = performance.now() + GIVE_UP_MS;
	let hasLostAnswer = false;
	while (performance.now() < givesUpAt) {
		await tools.sleep(POLL_MS);
		const answer = await askAgain(api, request);
		if (answer.status === "unanswered") {
			hasLostAnswer ||= answer.isLost;
			await tools.sleep(answer.waitMs);
			continue;
		}
		// An approval works once: the answer that got lost could be the one that said it was done.
		if (answer.status === "expired" && hasLostAnswer) throw unknownResult();
		const result = resultOf(answer);
		if (result) return result;
	}
	if (hasLostAnswer) throw unknownResult();
	throw new CliError("approval_expired", "Nobody answered in time. Run the command again.");
}

export async function perform(
	api: AccountApi,
	request: Omit<RunRequest, "approval">,
	options: OperationOptions,
): Promise<Record<string, unknown>> {
	const { approvalId, shouldWait, note, tools } = options;
	const answer = await api.run(approvalId ? { ...request, approval: approvalId } : request);
	const result = resultOf(answer);
	if (result) return result;
	const approval = answer.status === "approval_required" ? answer.approval : { id: approvalId as string };
	if (!shouldWait) throw new ApprovalPending(approval);
	if ("url" in approval) {
		note(`\nThis needs your approval in the browser:\n  ${approval.url}\n`);
		tools.openUrl(approval.url);
	}
	note("Waiting for the answer...");
	return waitForAnswer(api, { ...request, approval: approval.id }, options);
}
