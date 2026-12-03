// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// How long an agent pane you can't see keeps its feed, in minutes with 0
// for never. It belongs to this Mac's app, so it lives in localStorage,
// which can throw or hold anything, and every read falls back to the
// default. Every window takes up the others' changes.

import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";

import { t as translate } from "@maxhq/shared/i18n";
import { lingerMs, lingerOf } from "@maxhq/shared/settings/linger";

/** The storage key. */
export const LINGER_KEY = "maxhq.hidden-linger";

const load = (): number => {
	try {
		return lingerOf(localStorage.getItem(LINGER_KEY));
	} catch {
		return lingerOf(null);
	}
};

const store = createStore<{ readonly minutes: number }>(() => ({ minutes: load() }));

/** Keeps the pick and saves it. */
export const setLinger = (minutes: number): void => {
	store.setState({ minutes });
	try {
		localStorage.setItem(LINGER_KEY, String(minutes));
	} catch (error) {
		console.warn(
			translate("Couldn't save {{what}}", {
				what: translate("the hidden conversations setting"),
			}),
			error
		);
	}
};

/** The pick, in minutes with 0 for never. */
export const useLingerMinutes = (): number => useStore(store, (s) => s.minutes);

/** How long a hidden pane keeps its feed, or null for good. */
export const useLingerMs = (): number | null => lingerMs(useLingerMinutes());

/** Takes up the pick another window saves. Returns a function that stops. */
export const watchLinger = (): (() => void) => {
	const onStorage = (e: StorageEvent) => {
		if (e.key === LINGER_KEY) store.setState({ minutes: lingerOf(e.newValue) });
	};
	window.addEventListener("storage", onStorage);
	return () => window.removeEventListener("storage", onStorage);
};
