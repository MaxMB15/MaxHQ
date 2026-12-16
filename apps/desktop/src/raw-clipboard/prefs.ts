// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What you set in Settings for copy, cut and paste: the raw text keys, and
// whether the usual keys keep formatting or work as raw text. They live in
// localStorage, since keys belong to this computer, and every window takes
// up the others' changes. The window's listeners read them as each key
// comes, so a change works at once.

import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";

import { t as translate } from "@maxhq/shared/i18n";

import { readForms, type UsualForms, writeForms } from "./forms";
import { type Chord, type ClipboardEdit, type RawKeys, readRawKeys, writeRawKeys } from "./keys";

/** The raw text keys' storage key. */
export const RAW_KEYS_KEY = "maxhq.raw-text-keys";
/** The usual keys' storage key. */
export const FORMS_KEY = "maxhq.usual-clipboard";

/** Settings kept under one storage key, which reads as the defaults without it. */
const kept = <T extends object>(
	key: string,
	read: (raw: string | null) => T,
	write: (value: T) => string,
	what: () => string
) => {
	const load = (): string | null => {
		try {
			return localStorage.getItem(key);
		} catch {
			return null;
		}
	};
	let store: StoreApi<T> | null = null;
	const get = (): StoreApi<T> => (store ??= createStore<T>(() => read(load())));
	return {
		/** The store, read from storage the first time. */
		store: get,
		/** Changes some of the settings and saves them all. */
		set: (change: Partial<T>): void => {
			get().setState(change);
			try {
				localStorage.setItem(key, write(get().getState()));
			} catch (error) {
				console.warn(translate("Couldn't save {{what}}", { what: what() }), error);
			}
		},
		/** Puts the defaults back. */
		reset: (): void => {
			get().setState(read(null), true);
			try {
				localStorage.removeItem(key);
			} catch {
				// Nothing was saved to take away.
			}
		},
		/** Takes up what another window saved. */
		take: (event: StorageEvent): void => {
			if (event.key === key) get().setState(read(event.newValue), true);
		},
	};
};

const keptKeys = kept<RawKeys>(RAW_KEYS_KEY, readRawKeys, writeRawKeys, () =>
	translate("the raw text keys")
);
const keptForms = kept<UsualForms>(FORMS_KEY, readForms, writeForms, () =>
	translate("what the usual copy and paste keys do")
);

/** The raw text keys' store. */
export const rawKeysStore = keptKeys.store;

/** The raw text keys now. */
export const rawKeys = (): RawKeys => rawKeysStore().getState();

/** Reads the raw text keys. */
export const useRawKeys = (): RawKeys => useStore(rawKeysStore());

/** Sets the key for one of the three and saves it. */
export const setRawKey = (edit: ClipboardEdit, chord: Chord): void =>
	keptKeys.set({ [edit]: chord });

/** What the usual keys do now. */
export const usualForms = (): UsualForms => keptForms.store().getState();

/** Reads what the usual keys do. */
export const useUsualForms = (): UsualForms => useStore(keptForms.store());

/** Sets what the usual keys do and saves it. */
export const setUsualForms = keptForms.set;

/** Puts every key back as it came, and what the usual ones do. */
export const resetClipboardPrefs = (): void => {
	keptKeys.reset();
	keptForms.reset();
};

/** Takes up what another window saves. Returns a function that stops. */
export const watchClipboardPrefs = (): (() => void) => {
	const onStorage = (event: StorageEvent) => {
		keptKeys.take(event);
		keptForms.take(event);
	};
	window.addEventListener("storage", onStorage);
	return () => window.removeEventListener("storage", onStorage);
};
