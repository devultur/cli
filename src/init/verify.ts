import { createManagedClient, DevulturApiError } from "@devultur/cloud";
import type { AppSecret } from "./secret-file";

const UNAUTHORIZED = 401;
/** The key is good, but it can't list files: to answer that, the service already accepted it. */
const LIMITED_KEY_CODES = new Set(["insufficient_scope", "path_outside_prefix"]);

/** Without a code, it is the address of another project (403) or of one that no longer exists (404). */
const FOREIGN_ADDRESS_STATUSES = new Set([403, 404]);

export interface CheckedAddress {
	url: string;
	/** Where the app has it, or `null` if it is the service's. */
	place: string | null;
}

/** Tests the key against the service the app uses, with a read: it leaves nothing in the project, which may be the real one. */
export async function verifyKey({ key, place, removal }: AppSecret, address: CheckedAddress): Promise<void> {
	const apiUrl = address.url;
	try {
		await createManagedClient(key, apiUrl).assets.list({ limit: 1 });
	} catch (error) {
		if (!(error instanceof DevulturApiError)) {
			throw new Error(`${apiUrl} didn't answer when the key was checked: ${(error as Error).message}`);
		}
		if (LIMITED_KEY_CODES.has(error.code ?? "")) return;
		if (address.place && !error.code && FOREIGN_ADDRESS_STATUSES.has(error.status)) {
			throw new Error(
				`${apiUrl} isn't the address of the project of the key ${place}: ${error.message}. Change it in ${address.place} and run devultur init again.`,
			);
		}
		if (error.status !== UNAUTHORIZED) throw new Error(`The key couldn't be checked: ${error.message}`);
		throw new Error(
			`${apiUrl} doesn't accept the key ${place}: ${error.message}. To connect the app again, ${removal} and run devultur init.`,
		);
	}
}
