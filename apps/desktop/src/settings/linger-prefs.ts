// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// How long an agent pane you can't see keeps its feed, in minutes with 0
// for never. It belongs to this Mac's app, so it lives in localStorage, and
// every window takes up the others' changes.

import { useStore } from "zustand";

import { storageAt } from "@/lib/window-storage";
import { t as translate } from "@maxhq/shared/i18n";
import { keptPref } from "@maxhq/shared/lib/kept-pref";
import { lingerMs, lingerOf } from "@maxhq/shared/settings/linger";

/** The storage key. */
export const LINGER_KEY = "maxhq.hidden-linger";

const pref = keptPref<{ readonly minutes: number }>({
	storage: storageAt(LINGER_KEY),
	read: (text) => ({ minutes: lingerOf(text) }),
	write: ({ minutes }) => String(minutes),
	what: () => translate("the hidden conversations setting"),
});

/** Keeps the pick and saves it. */
export const setLinger = (minutes: number): void => pref.set({ minutes });

/** The pick, in minutes with 0 for never. */
export const useLingerMinutes = (): number => useStore(pref.store, (s) => s.minutes);

/** How long a hidden pane keeps its feed, or null for good. */
export const useLingerMs = (): number | null => lingerMs(useLingerMinutes());

/** Takes up the pick another window saves. Returns a function that stops. */
export const watchLinger = pref.follow;
