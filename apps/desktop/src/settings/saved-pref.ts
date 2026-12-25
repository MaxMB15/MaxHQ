// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A setting of this app's with one value. It lives in localStorage, since it
// belongs to this computer's view, and every window takes up the others'
// changes.

import { useStore } from "zustand";

import type { Services } from "@/app/services";
import { storageAt } from "@/lib/window-storage";
import { type KeptPref, keptPref } from "@maxhq/shared/lib/kept-pref";
import { perSource } from "@maxhq/shared/lib/per-source";

/** A setting with one value. */
export type SavedPref<T> = {
	/** Changes it and saves it. */
	readonly set: (services: Services, value: T) => void;
	/** What it is. */
	readonly use: (services: Services) => T;
	/** Takes up what another window saves. Returns a function that stops. */
	readonly watch: (services: Services) => () => void;
};

/**
 * The setting kept under `key`. `what` names it, for when it can't be saved.
 * `read` gets null when nothing is.
 */
export const savedPref = <T>(
	key: string,
	what: () => string,
	read: (text: string | null) => T,
	write: (value: T) => string
): SavedPref<T> => {
	const prefOf = perSource<Services, KeptPref<{ readonly value: T }>>(() =>
		keptPref({
			storage: storageAt(key),
			read: (text) => ({ value: read(text) }),
			write: ({ value }) => write(value),
			what,
		})
	);
	return {
		set: (services, value) => prefOf(services).set({ value }),
		use: (services) => useStore(prefOf(services).store, (s) => s.value),
		watch: (services) => prefOf(services).follow(),
	};
};
