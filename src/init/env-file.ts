// The app's environment files, as dotenv reads them: if a name is there twice, the last line counts.
import { readFile } from "node:fs/promises";

// One byte, one character: what isn't changed goes back to the file the same, whatever its encoding.
export const BYTES = "latin1";

/** A file's text, or empty if there isn't one that can be read. */
export const readBytes = (path: string): Promise<string> => readFile(path, BYTES).catch(() => "");

// dotenv's line (`LINE`, in its lib/main.js): `NAME=value` or `NAME: value`, with the value up to a `#` or in quotes, where
// it can have anything, even line breaks. The first three bytes are the mark some editors start a file with.
const LINES =
	/^((?:\xEF\xBB\xBF)?\s*)(export\s+)?([\w.-]+)(?:\s*=\s*?|:\s+?)(\s*'(?:\\'|[^'])*'|\s*"(?:\\"|[^"])*"|\s*`(?:\\`|[^`])*`|[^#\r\n]+)?[^\S\r\n]*(#.*)?$/gm;

interface Line {
	/** Where it starts, without the spaces before it, and where it ends. */
	start: number;
	end: number;
	/** `export `, if it has it. */
	prefix: string;
	value: string;
	comment: string;
}

function lineOf(text: string, name: string): Line | null {
	const match = [...text.matchAll(LINES)].filter(([, , , found]) => found === name).at(-1);
	if (!match) return null;
	const [line, blank = "", prefix = "", , rawValue = "", comment = ""] = match;
	const value = rawValue.trim();
	return {
		start: match.index + blank.length,
		end: match.index + line.length,
		prefix,
		value: /^(['"`])([\s\S]*)\1$/.exec(value)?.[2] ?? value,
		comment,
	};
}

/** A variable's value: empty if it has none (`NAME=`), and `null` if it isn't there. */
export function valueIn(text: string, name: string): string | null {
	// Decoded as an app does it: that way a space that isn't ASCII is a space too, and not part of the name or the value.
	return lineOf(Buffer.from(text, BYTES).toString("utf8"), name)?.value ?? null;
}

/** The text without the line that counts for that variable. */
export function withoutLine(text: string, name: string): string {
	const line = lineOf(text, name);
	return line ? `${text.slice(0, line.start)}${text.slice(line.end).replace(/^\r?\n/, "")}` : text;
}

/** `line`, with the line break that the end of `text` is missing. */
export const asNewLine = (text: string, line: string) => `${text === "" || text.endsWith("\n") ? "" : "\n"}${line}\n`;

/** With the line that counts set to that value, or `null` if there isn't an empty one: with two, which one the app reads is unknown. */
function withLineCompleted(text: string, name: string, value: string, note: string): string | null {
	const line = lineOf(text, name);
	if (line?.value !== "") return null;
	const comment = line.comment && ` ${line.comment}`;
	const completed = `${text.slice(0, line.start)}# ${note}\n${line.prefix}${name}=${value}${comment}${text.slice(line.end)}`;
	// The app decodes the file, and may read another line.
	return valueIn(completed, name) === value ? completed : null;
}

/**
 * The text with the variable set to that value. It never changes one that already had another: with no empty one to fill, it goes last.
 *
 * `note` is a comment that goes right before, and it isn't decoration. Node's reader (`util.parseEnv`, the one Vite 8 uses) takes the
 * line after an empty variable with a space (`VITE_TITLE= `) as its value: without the comment, that would be the secret's line, and
 * it would end up in the browser. It also misses a variable that starts the file after the mark of some editors.
 */
export const withValue = (text: string, name: string, value: string, note: string): string =>
	withLineCompleted(text, name, value, note) ?? `${text}${asNewLine(text, `# ${note}\n${name}=${value}`)}`;
