// `devultur domains list | add | check | primary | remove`: a project's own domains.
import { type Action, type ActionRun, type Answer, CHANGE_HELP, commandWithActions } from "../account/action";
import { CliError } from "../account/api";

const USAGE = `Usage: devultur domains <action> [options]

Actions:
  list                    The project's domains, with the DNS records each one needs
  add <hostname>          Connect a subdomain, like media.example.com, and say which DNS records to create
  check <hostname>        Check its DNS and its certificate now
  primary <hostname>      Use it in the links that Devultur creates. It has to be working
  remove <hostname>       Remove it. The links published with it stop working right away

Options:
  --project <slug>        The project. Default: the one in this folder's devultur.json
${CHANGE_HELP}`;

const POLL_MS = 3_000;
const MAX_POLLS = 10;

interface Domain {
	hostname: string;
	status: string;
	isPrimary: boolean;
	/** Just asked: the provider hasn't said all its records yet. */
	isBeingAdded: boolean;
	records: Array<{ type: string; name: string; value: string; check: string | null }>;
	failure: { hint: string } | null;
	/** When the last check that was asked ended. */
	checkFinishedAt: number | null;
}

const project = { type: "string" } as const;

/** The records still matter while it isn't working. */
function describe({ hostname, status, isPrimary, isBeingAdded, records, failure }: Domain): string[] {
	const lines = [`${hostname}  ${status}${isPrimary ? "  (primary)" : ""}`];
	if (failure) lines.push(`  ${failure.hint}`);
	if (status === "active") return lines;
	lines.push("  It needs these records in its DNS:");
	for (const { type, name, value, check } of records) {
		lines.push(`  ${type}  ${name}  →  ${value}${check ? `  (${check.replaceAll("_", " ")})` : ""}`);
	}
	if (isBeingAdded)
		lines.push("  It's still being connected, and may need more. See it again with devultur domains list.");
	return lines;
}

async function domainsOf(run: ActionRun, slug: string): Promise<Domain[]> {
	return (await run.read("domains.list", { project: slug })).domains as Domain[];
}

const RATE_LIMITED = 429;
const SERVER_ERROR = 500;
/** An outage of a moment. The change is already done: it isn't a failure. */
const isPassing = (error: unknown) =>
	error instanceof CliError && (error.status === 0 || error.status === RATE_LIMITED || error.status >= SERVER_ERROR);

interface Wait {
	first: Domain;
	isDone: (domain: Domain) => boolean;
}

/** The service talks to the provider on its own. This asks until it's done, or gives the last thing it knew. */
async function settled(run: ActionRun, slug: string, { first, isDone }: Wait): Promise<Domain> {
	let domain = first;
	for (let poll = 0; poll < MAX_POLLS && !isDone(domain); poll++) {
		await run.context.tools.sleep(POLL_MS);
		const domains = await domainsOf(run, slug).catch((error: unknown) => {
			if (isPassing(error)) return null;
			throw error;
		});
		if (!domains) continue;
		const found = domains.find(({ hostname }) => hostname === first.hostname);
		if (!found) {
			throw new CliError(
				"cloudflare_error",
				`${first.hostname} couldn't be connected. Try again in a few minutes. If it happens again, contact support`,
			);
		}
		domain = found;
	}
	return domain;
}

const answerWith = (domain: Domain): Answer => ({ data: { domain }, lines: describe(domain) });

const list: Action = {
	flags: { project },
	async run(run) {
		const domains = await domainsOf(run, await run.project());
		return {
			data: { domains },
			lines: domains.length > 0 ? domains.flatMap(describe) : ["This project has no domains."],
		};
	},
};

const add: Action = {
	positionals: ["hostname"],
	isChange: true,
	flags: { project },
	async run(run, [hostname = ""]) {
		const slug = await run.project();
		const plan = [
			`Connect the domain ${hostname} to ${slug}.`,
			"If the project has no main domain, its links will use this one once it works.",
			"If it's over the domains included in your plan, it's charged every month.",
		];
		if (!(await run.confirms({ plan }))) return null;
		const { domain } = await run.perform("domains.add", { project: slug, hostname });
		return answerWith(
			await settled(run, slug, { first: domain as Domain, isDone: ({ isBeingAdded }) => !isBeingAdded }),
		);
	},
};

const check: Action = {
	positionals: ["hostname"],
	flags: { project },
	async run(run, [hostname = ""]) {
		const slug = await run.project();
		const { domain, isChecking } = await run.read("domains.check", { project: slug, hostname });
		const asked = domain as Domain;
		if (!isChecking) {
			const answer = answerWith(asked);
			const reason = "It was checked or added a moment ago, so this is how it was then. Ask again in 10 seconds.";
			return { data: { ...answer.data, checked: false }, lines: [...answer.lines, reason] };
		}
		const isDone = ({ checkFinishedAt }: Domain) => checkFinishedAt !== asked.checkFinishedAt;
		const checked = await settled(run, slug, { first: asked, isDone });
		if (!isDone(checked))
			throw new CliError("check_failed", `${asked.hostname} couldn't be checked now. Try again later`);
		return { ...answerWith(checked), data: { domain: checked, checked: true } };
	},
};

const primary: Action = {
	positionals: ["hostname"],
	isChange: true,
	flags: { project },
	async run(run, [hostname = ""]) {
		const slug = await run.project();
		if (!(await run.confirms({ plan: [`Use ${hostname} in the links that Devultur creates for ${slug}.`] })))
			return null;
		return answerWith((await run.perform("domains.set_primary", { project: slug, hostname })).domain as Domain);
	},
};

const remove: Action = {
	positionals: ["hostname"],
	isChange: true,
	flags: { project },
	async run(run, [hostname = ""]) {
		const slug = await run.project();
		const plan = [`Remove ${hostname} from ${slug}. The links published with it stop working right away.`];
		if (!(await run.confirms({ plan, isRisky: true }))) return null;
		const result = await run.perform("domains.remove", { project: slug, hostname });
		return { data: result, lines: [`Removed ${result.removed}.`] };
	},
};

export const domainsCommand = commandWithActions(
	{ name: "domains", summary: "List, connect and remove a project's own domains", usage: USAGE },
	{ list, add, check, primary, remove },
);
