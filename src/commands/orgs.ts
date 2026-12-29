// `devultur orgs list`: where the person can work.
import { type Action, commandWithActions, JSON_HELP } from "../account/action";

const USAGE = `Usage: devultur orgs list [--json]

Lists the organizations you belong to. devultur projects names them by their slug.

Options:
${JSON_HELP}`;

interface Organization {
	slug: string;
	name: string;
	role: string;
}

const list: Action = {
	async run(run) {
		const result = await run.perform("organizations.list");
		const lines = (result.organizations as Organization[]).map(({ slug, name, role }) => `${slug}  ${name}  (${role})`);
		return { data: result, lines };
	},
};

export const orgsCommand = commandWithActions(
	{ name: "orgs", summary: "List the organizations you belong to", usage: USAGE },
	{ list },
);
