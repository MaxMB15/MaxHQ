// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Reading again, and when this phone may send its yes to a repository's git
// settings. No React Native here, so the tests use it.

import type { ChangesReader, KeptTrust } from "@maxhq/shared/changes/reader";

/** Reads the list again, and resolves once the read has ended either way. */
export const readAgain = (reader: Pick<ChangesReader, "refresh" | "store">): Promise<void> =>
	new Promise((resolve) => {
		reader.refresh();
		if (!reader.store.getState().reading) return resolve();
		const stop = reader.store.subscribe(({ reading }) => {
			if (reading) return;
			stop();
			resolve();
		});
	});

/**
 * The kept yes while `lets` says the device takes one from this phone. A
 * device refuses a read that carries a yes from any other phone, so with
 * the switch off again the read goes without it and asks anew.
 */
export const trustWhile = (kept: KeptTrust, lets: () => boolean): KeptTrust => ({
	read: () => (lets() ? kept.read() : null),
	write: (token) => {
		if (lets()) kept.write(token);
	},
});
