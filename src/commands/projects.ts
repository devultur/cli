// `devultur projects list | create | delete`
import { type Action, CHANGE_HELP, commandWithActions } from "../account/action";
import { UsageError } from "../account/usage-error";

const USAGE = `Usage: devultur projects <action> [options]

Actions:
  list                    Your projects, in all your organizations
  create <name>           Create a project, without API keys
  delete <project>        Delete a project and all its files. It can't be undone

Options:
  --org <slug>            The organization. Needed to create if you're in more than one: devultur orgs list
  --slug <slug>           create: the project's address. Default: from its name
  --encrypt, --no-encrypt create: whether private files are stored encrypted. One of them is needed
${CHANGE_HELP}`;

interface Project {
	slug: string;
	name: string;
	organization?: string;
}

const list: Action = {
	flags: { org: { type: "string" } },
	async run(run) {
		const organization = run.text("org");
		const result = await run.perform("projects.list", { ...(organization && { organization }) });
		const projects = result.projects as Project[];
		const width = Math.max(0, ...projects.map(({ slug }) => slug.length));
		const lines = projects.map(({ slug, name, organization }) => `${slug.padEnd(width)}  ${name}  (${organization})`);
		return { data: result, lines: lines.length > 0 ? lines : ["There are no projects yet."] };
	},
};

const create: Action = {
	positionals: ["name"],
	isChange: true,
	flags: {
		org: { type: "string" },
		slug: { type: "string" },
		encrypt: { type: "boolean" },
		"no-encrypt": { type: "boolean" },
	},
	async run(run, [name = ""]) {
		const { encrypt = false, "no-encrypt": isPlain = false } = run.flags;
		if (encrypt === isPlain) {
			throw new UsageError("Choose --encrypt or --no-encrypt: how the project stores its private files");
		}
		const [organization, slug] = [run.text("org"), run.text("slug")];
		const plan = `Create the project ${name}${organization ? ` in ${organization}` : ""}, with its private files ${encrypt ? "encrypted" : "not encrypted"}.`;
		if (!(await run.confirms({ plan: [plan] }))) return null;
		const input = { name, encrypt, ...(organization && { organization }), ...(slug && { slug }) };
		const result = await run.perform("projects.create", input);
		const project = result.project as Project;
		return {
			data: result,
			lines: [
				`Created ${project.name}: ${project.slug}`,
				`Next, a key for your app: devultur keys create <name> --project ${project.slug}`,
			],
		};
	},
};

const remove: Action = {
	positionals: ["project"],
	isChange: true,
	async run(run, [project = ""]) {
		const plan = `Delete the project ${project} and all its files. It can't be undone.`;
		if (!(await run.confirms({ plan: [plan], isRisky: true }))) return null;
		const result = await run.perform("projects.delete", { project });
		return { data: result, lines: [`Deleted ${result.deleted}.`] };
	},
};

export const projectsCommand = commandWithActions(
	{ name: "projects", summary: "List, create and delete projects", usage: USAGE },
	{ list, create, delete: remove },
);
