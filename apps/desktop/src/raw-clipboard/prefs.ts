// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What you set in Settings for copy, cut and paste: the raw text keys, and
// whether the usual keys keep formatting or work as raw text. They live in
// localStorage, since keys belong to this computer, and every window takes
// up the others' changes. The window's listeners read them as each key
// comes, so a change works at once.

import { useStore } from "zustand";
import type { StoreApi } from "zustand/vanilla";

import { storageAt } from "@/lib/window-storage";
import { t as translate } from "@maxhq/shared/i18n";
import { keptPref } from "@maxhq/shared/lib/kept-pref";

import type { Chord } from "@/keys/chord";

import { readForms, type UsualForms, writeForms } from "./forms";
import { type ClipboardEdit, type RawKeys, readRawKeys, writeRawKeys } from "./keys";

/** The raw text keys' storage key. */
export const RAW_KEYS_KEY = "maxhq.raw-text-keys";
/** The usual keys' storage key. */
export const FORMS_KEY = "maxhq.usual-clipboard";

const keptKeys = keptPref<RawKeys>({
	storage: storageAt(RAW_KEYS_KEY),
	read: readRawKeys,
	write: writeRawKeys,
	what: () => translate("the raw text keys"),
});
const keptForms = keptPref<UsualForms>({
	storage: storageAt(FORMS_KEY),
	read: readForms,
	write: writeForms,
	what: () => translate("what the usual copy and paste keys do"),
});

/** The raw text keys' store. */
export const rawKeysStore = (): StoreApi<RawKeys> => keptKeys.store;

/** The raw text keys now. */
export const rawKeys = (): RawKeys => keptKeys.store.getState();

/** Reads the raw text keys. */
export const useRawKeys = (): RawKeys => useStore(keptKeys.store);

/** Sets the key for one of the three and saves it. */
export const setRawKey = (edit: ClipboardEdit, chord: Chord): void =>
	keptKeys.set({ [edit]: chord });

/** The store of what the usual keys do. */
export const usualFormsStore = (): StoreApi<UsualForms> => keptForms.store;

/** What the usual keys do now. */
export const usualForms = (): UsualForms => keptForms.store.getState();

/** Reads what the usual keys do. */
export const useUsualForms = (): UsualForms => useStore(keptForms.store);

/** Sets what the usual keys do and saves it. */
export const setUsualForms = keptForms.set;

/** Puts every key back as it came, and what the usual ones do. */
export const resetClipboardPrefs = (): void => {
	keptKeys.reset();
	keptForms.reset();
};

/** Takes up what another window saves. Returns a function that stops. */
export const watchClipboardPrefs = (): (() => void) => {
	const stops = [keptKeys.follow(), keptForms.follow()];
	return () => stops.forEach((stop) => stop());
};
