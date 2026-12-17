// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import type { DraftStorage } from "../composer/saved-drafts";

/** A storage that writes once typing pauses. `flush` writes what waits now. */
export type LaterStorage = DraftStorage & { readonly flush: () => void };

/**
 * `storage` for text that's written as you type it, where each write goes to
 * a file: it writes at most every `delay` milliseconds, and reads what waits
 * as if it were written.
 */
export const laterStorage = (storage: DraftStorage, delay = 300): LaterStorage => {
	let waiting: string | null = null;
	let timer: ReturnType<typeof setTimeout> | null = null;
	const flush = () => {
		if (timer !== null) clearTimeout(timer);
		timer = null;
		const text = waiting;
		waiting = null;
		if (text === null) return;
		try {
			storage.write(text);
		} catch {
			// Full or gone, so the text lasts only while the app runs.
		}
	};
	return {
		read: () => waiting ?? storage.read(),
		write: (text) => {
			waiting = text;
			timer ??= setTimeout(flush, delay);
		},
		flush,
	};
};
