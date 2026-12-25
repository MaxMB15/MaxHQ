// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A setting of this phone's with one value. It stays in a file in the app's
// documents, as the send button's pick does.

import { useStore } from "zustand";

import { keptPref } from "@maxhq/shared/lib/kept-pref";

import { documentStorage } from "../../platform/storage";

/** A setting with one value. */
export type SavedPref<T> = {
	/** Changes it and keeps it. */
	readonly set: (value: T) => void;
	/** What it is. */
	readonly use: () => T;
};

/** The setting kept in the file `name`. `read` gets null when there's none. */
export const savedPref = <T>(
	name: string,
	read: (text: string | null) => T,
	write: (value: T) => string
): SavedPref<T> => {
	const pref = keptPref<{ readonly value: T }>({
		storage: documentStorage(name),
		read: (text) => ({ value: read(text?.trim() ?? null) }),
		write: ({ value }) => write(value),
		what: () => name,
	});
	return {
		set: (value) => pref.set({ value }),
		use: () => useStore(pref.store, (s) => s.value),
	};
};
