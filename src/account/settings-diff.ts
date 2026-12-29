// What a request changes in a project's settings, as lines a person can read: `upload.image.maxSizeBytes: 1000 → 2000`.

type Fields = Record<string, unknown>;

const isObject = (value: unknown): value is Fields =>
	value !== null && typeof value === "object" && !Array.isArray(value);

const isEmpty = (value: unknown) =>
	value === null || value === undefined || (Array.isArray(value) && value.length === 0);

const show = (value: unknown) => (isEmpty(value) ? "nothing" : JSON.stringify(value));

/** Only what the request names: the rest doesn't change. */
export function settingsDiff(current: Fields, request: Fields, path = ""): string[] {
	return Object.entries(request).flatMap(([name, next]) => {
		const [before, place] = [current[name], `${path}${name}`];
		if (isObject(next)) return settingsDiff(isObject(before) ? before : {}, next, `${place}.`);
		if (isObject(before) && isEmpty(next)) return [`${place}: ${show(before)} → nothing`];
		return show(before) === show(next) ? [] : [`${place}: ${show(before)} → ${show(next)}`];
	});
}
