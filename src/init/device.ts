import os from "node:os";

/** Who approves reads it. In a container there may be no user with a name. */
export function deviceName(): string {
	try {
		return `${os.userInfo().username}@${os.hostname()}`;
	} catch {
		return os.hostname();
	}
}
