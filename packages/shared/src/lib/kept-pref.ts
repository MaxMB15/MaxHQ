// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A setting an app keeps for itself, such as whether the sidebar shows. It's
// one string in the platform's storage: localStorage on the desktop, which
// every window shares, and a file in the app's documents on the phone. The
// storage can throw or hold anything, so a read that fails gives the
// defaults, and a save that fails keeps the change until the app closes.

import { createStore, type StoreApi } from "zustand/vanilla";

import type { DraftStorage } from "../composer/saved-drafts";
import { t } from "../i18n";

/** Where one setting is kept. */
export type PrefStorage = DraftStorage & {
	/** Forgets it, so it reads as the defaults again. */
	readonly clear: () => void;
	/**
	 * Hears what another window saves, null once it's cleared. Returns a
	 * function that stops. An app with one window leaves it out.
	 */
	readonly watch?: (changed: (text: string | null) => void) => () => void;
};

/** How a value is kept as text. */
export type Kept<T> = {
	readonly storage: PrefStorage;
	/** Reads the text, or gives the defaults for null. */
	readonly read: (text: string | null) => T;
	readonly write: (value: T) => string;
	/** What it is, such as "the sidebar settings", for when it can't be saved. */
	readonly what: () => string;
};

/** A value kept in storage, for a store of your own to hold. */
export type StoredValue<T> = {
	readonly load: () => T;
	readonly save: (value: T) => void;
	/** Hears each value another window saves. Returns a function that stops. */
	readonly follow: (changed: (value: T) => void) => () => void;
};

/** Reads, saves and follows one value in storage. None of it throws. */
export const storedValue = <T>({ storage, read, write, what }: Kept<T>): StoredValue<T> => {
	const orDefaults = (text: () => string | null): T => {
		try {
			return read(text());
		} catch {
			return read(null);
		}
	};
	return {
		load: () => orDefaults(storage.read),
		save: (value) => {
			try {
				storage.write(write(value));
			} catch (error) {
				console.warn(t("Couldn't save {{what}}", { what: what() }), error);
			}
		},
		follow: (changed) =>
			storage.watch?.((text) => changed(orDefaults(() => text))) ?? (() => undefined),
	};
};

/** A kept setting with its store. */
export type KeptPref<T> = {
	/** The setting now, read from storage when this was made. */
	readonly store: StoreApi<T>;
	/** Changes some of it and saves it all. */
	readonly set: (change: Partial<T>) => void;
	/** Puts the defaults back and forgets what was saved. */
	readonly reset: () => void;
	/** Takes up what other windows save. Returns a function that stops. */
	readonly follow: () => () => void;
};

/**
 * Keeps a setting in a store and in storage. `adopt` says what another
 * window's save changes here, given what this window has. All of it, unless
 * a part is the window's own.
 */
export const keptPref = <T extends object>(
	kept: Kept<T> & { readonly adopt?: (saved: T, now: T) => T }
): KeptPref<T> => {
	const { load, save, follow } = storedValue(kept);
	const store = createStore<T>(load);
	return {
		store,
		set: (change) => {
			store.setState(change);
			save(store.getState());
		},
		reset: () => {
			store.setState(kept.read(null), true);
			try {
				kept.storage.clear();
			} catch {
				// Nothing was saved to forget.
			}
		},
		follow: () =>
			follow((saved) =>
				store.setState((now) => (kept.adopt ? kept.adopt(saved, now) : saved), true)
			),
	};
};
