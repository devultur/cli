// `devultur.json`: which project an app uses and the project's settings, without secrets. It goes in the repository, and
// `devultur apply` takes it to another project.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { UsageError } from "./usage-error";

export const PROJECT_FILE = "devultur.json";

export type Fields = Record<string, unknown>;

export interface ProjectFile {
	project?: string;
	settings?: Fields;
}

export const isFields = (value: unknown): value is Fields =>
	value !== null && typeof value === "object" && !Array.isArray(value);

/** The text of a file, also as Windows PowerShell writes it: UTF-16, or with a mark at the start. */
export function decodeText(bytes: Buffer): string {
	const isUtf16 = bytes[0] === 0xff && bytes[1] === 0xfe;
	return bytes.toString(isUtf16 ? "utf16le" : "utf8").replace(/^\uFEFF/, "");
}

export function parseProjectFile(text: string, name: string): ProjectFile {
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		throw new UsageError(`${name} isn't valid JSON`);
	}
	if (!isFields(value)) throw new UsageError(`${name} has to be a JSON object`);
	const { project, settings } = value;
	if (project !== undefined && typeof project !== "string") throw new UsageError(`"project" in ${name} is a slug`);
	if (settings !== undefined && !isFields(settings)) throw new UsageError(`"settings" in ${name} is an object`);
	return { ...(project && { project }), ...(settings && { settings }) };
}

export async function readProjectFile(root: string): Promise<ProjectFile | null> {
	const bytes = await readFile(join(root, PROJECT_FILE)).catch((error: NodeJS.ErrnoException) => {
		if (error.code === "ENOENT") return null;
		throw new Error(`${PROJECT_FILE} can't be read (${error.code})`);
	});
	return bytes === null ? null : parseProjectFile(decodeText(bytes), PROJECT_FILE);
}

export const printProjectFile = (file: ProjectFile) => `${JSON.stringify(file, null, "\t")}\n`;

const withoutRules = (current: Fields, wanted: Fields): Fields => ({
	...Object.fromEntries(
		Object.keys(current)
			.filter((name) => !Object.hasOwn(wanted, name))
			.map((name) => [name, null]),
	),
	...wanted,
});

const fieldsIn = (value: unknown): Fields => (isFields(value) ? value : {});

/**
 * What to ask so that the project ends up with exactly those settings. An update only changes what it names, so the rules the
 * project has and the file doesn't are named to remove them. A whole part the file leaves out isn't touched.
 */
export function requestToMatch(current: Fields, wanted: Fields): Fields {
	const { upload, captions } = wanted;
	const request: Fields = { ...wanted };
	if (isFields(captions)) request.captions = withoutRules(fieldsIn(current.captions), captions);
	if (!isFields(upload)) return request;
	const currentUpload = fieldsIn(current.upload);
	const types = new Set([...Object.keys(currentUpload), ...Object.keys(upload)]);
	request.upload = Object.fromEntries(
		[...types].map((type) => {
			const [before, next] = [fieldsIn(currentUpload[type]), upload[type] ?? {}];
			if (!isFields(next)) return [type, next];
			const rules = withoutRules(before, next);
			const { optimize } = next;
			return [
				type,
				isFields(optimize) ? { ...rules, optimize: withoutRules(fieldsIn(before.optimize), optimize) } : rules,
			];
		}),
	);
	return request;
}
