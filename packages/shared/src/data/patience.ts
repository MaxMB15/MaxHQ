// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Waiting for a device's link to send something. Right after the phone's
// app opens, its links are still on their way up, and a request on a link
// that's down is refused at once. An answer, a message or an upload tries
// again here until the link takes it. Only a request that never left goes
// again, so nothing goes twice, and none goes long after you gave it: a
// phone that slept meanwhile drops it, as what it was about may have
// changed.

import type { CommandError } from "../bindings";

/** How long something you send waits for its device's link. */
export const LINK_PATIENCE_MS = 20_000;

/** How often it tries. */
export const RETRY_MS = 500;

type Answered =
	{ readonly status: "ok" } | { readonly status: "error"; readonly error: CommandError };

/** Whether a request never left, since the link to its device was down. */
export const neverLeft = (result: Answered): boolean =>
	result.status === "error" && result.error.kind === "not_connected";

export type Patience<T> = {
	/** Whether to try again after this result. Only one that never left, unless given. */
	readonly again?: (result: T) => boolean;
	readonly patience?: number;
	readonly wait?: (ms: number) => Promise<void>;
};

/** Sends, and tries again while the result says it may still go. Gives the last result. */
export const withPatience = async <T extends Answered>(
	send: () => Promise<T>,
	{
		again = neverLeft,
		patience = LINK_PATIENCE_MS,
		wait = (ms) => new Promise((done) => setTimeout(done, ms)),
	}: Patience<T> = {}
): Promise<T> => {
	const started = Date.now();
	for (let waited = 0; ; waited += RETRY_MS) {
		const result = await send();
		if (waited >= patience || !again(result)) return result;
		await wait(RETRY_MS);
		// The phone slept through the rest of the wait.
		if (Date.now() - started > patience + 2 * RETRY_MS) return result;
	}
};
