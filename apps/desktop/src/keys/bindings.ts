// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The keys you gave the app's shortcuts in place of their own, kept on this
// computer. A shortcut without one here has the key it came with, and one
// set to null has no key at all. Every window takes up a change at once, and
// the hints that name a key draw again.

import { useStore } from "zustand";

import { storageAt } from "@/lib/window-storage";
import { refreshTexts, t } from "@maxhq/shared/i18n";
import { keptPref } from "@maxhq/shared/lib/kept-pref";

import { type Chord, chordFrom, type KeyPress, pressMatches } from "./chord";

/** Your keys, by the shortcut's name. */
export type Bindings = Readonly<Record<string, Chord | null>>;

/** Their storage key. */
export const BINDINGS_KEY = "maxhq.shortcuts";

// Bump when the saved shape changes, so old settings read as the defaults.
const VERSION = 1;

/** Reads saved keys, less any that doesn't check out. */
export const readBindings = (raw: string | null): { readonly keys: Bindings } => {
	const keys: Record<string, Chord | null> = {};
	try {
		const saved = JSON.parse(raw ?? "null") as { version?: unknown; keys?: unknown } | null;
		if (saved?.version === VERSION && typeof saved.keys === "object") {
			for (const [id, value] of Object.entries(saved.keys ?? {})) {
				const chord = chordFrom(value);
				if (chord !== null || value === null) keys[id] = chord;
			}
		}
	} catch {
		// Text that isn't ours reads as no keys.
	}
	return { keys };
};

const kept = keptPref<{ readonly keys: Bindings }>({
	storage: storageAt(BINDINGS_KEY),
	read: readBindings,
	write: ({ keys }) => JSON.stringify({ version: VERSION, keys }),
	what: () => t("your keyboard shortcuts"),
});

/** Your keys now. */
export const bindings = (): Bindings => kept.store.getState().keys;

/** Reads your keys. */
export const useBindings = (): Bindings => useStore(kept.store, (s) => s.keys);

/** Whether a press is a key you gave one of the shortcuts, which then has it alone. */
export const isYourKey = (press: KeyPress): boolean =>
	Object.values(bindings()).some((chord) => chord !== null && pressMatches(press, chord));

/** Gives a shortcut a key, or none with null. */
export const setBinding = (id: string, chord: Chord | null): void => {
	kept.set({ keys: { ...bindings(), [id]: chord } });
	refreshTexts();
};

/** Gives a shortcut the key it came with, or every one without an `id`. */
export const resetBindings = (id?: string): void => {
	const others = Object.entries(bindings()).filter(([name]) => id !== undefined && name !== id);
	if (others.length === 0) kept.reset();
	else kept.set({ keys: Object.fromEntries(others) });
	refreshTexts();
};

/** Takes up what another window saves. Returns a function that stops. */
export const watchBindings = (): (() => void) => {
	const stops = [kept.follow(), kept.store.subscribe(refreshTexts)];
	return () => stops.forEach((stop) => stop());
};
