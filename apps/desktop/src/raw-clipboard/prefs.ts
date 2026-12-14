// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The raw text keys you set in Settings. They live in localStorage, since
// keys belong to this computer, and every window takes up the others'
// changes. The window's key listener reads them as each key comes, so a
// change works at once.

import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";

import { t as translate } from "@maxhq/shared/i18n";

import {
	type Chord,
	DEFAULT_RAW_KEYS,
	type RawEdit,
	type RawKeys,
	readRawKeys,
	writeRawKeys,
} from "./keys";

/** The storage key. */
export const RAW_KEYS_KEY = "maxhq.raw-text-keys";

const load = (): string | null => {
	try {
		return localStorage.getItem(RAW_KEYS_KEY);
	} catch {
		return null;
	}
};

let store: StoreApi<RawKeys> | null = null;

/** The keys' store, read from storage the first time. */
export const rawKeysStore = (): StoreApi<RawKeys> =>
	(store ??= createStore<RawKeys>(() => readRawKeys(load())));

/** The keys now. */
export const rawKeys = (): RawKeys => rawKeysStore().getState();

/** Reads the keys. */
export const useRawKeys = (): RawKeys => useStore(rawKeysStore());

const save = (keys: RawKeys) => {
	try {
		localStorage.setItem(RAW_KEYS_KEY, writeRawKeys(keys));
	} catch (error) {
		console.warn(
			translate("Couldn't save {{what}}", { what: translate("the raw text keys") }),
			error
		);
	}
};

/** Sets the key for one of the three and saves it. */
export const setRawKey = (edit: RawEdit, chord: Chord): void => {
	const keys = rawKeysStore();
	keys.setState({ [edit]: chord });
	save(keys.getState());
};

/** Puts every key back as it came. */
export const resetRawKeys = (): void => {
	rawKeysStore().setState(DEFAULT_RAW_KEYS, true);
	try {
		localStorage.removeItem(RAW_KEYS_KEY);
	} catch {
		// Nothing was saved to take away.
	}
};

/** Takes up the keys another window saves. Returns a function that stops. */
export const watchRawKeys = (): (() => void) => {
	const onStorage = (event: StorageEvent) => {
		if (event.key === RAW_KEYS_KEY) rawKeysStore().setState(readRawKeys(event.newValue), true);
	};
	window.addEventListener("storage", onStorage);
	return () => window.removeEventListener("storage", onStorage);
};
