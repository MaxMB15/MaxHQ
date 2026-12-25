// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// How long a screen you can't see keeps its agent's feed, in minutes with
// 0 for never. It's about this phone's memory, so it stays in a file in
// the app's documents, as the composer's pick does.

import { useStore } from "zustand";

import { keptPref } from "@maxhq/shared/lib/kept-pref";
import { lingerMs, lingerOf } from "@maxhq/shared/settings/linger";

import { documentStorage } from "../../platform/storage";

const pref = keptPref<{ readonly minutes: number }>({
	storage: documentStorage("hidden-linger.txt"),
	read: (text) => ({ minutes: lingerOf(text) }),
	write: ({ minutes }) => String(minutes),
	what: () => "the hidden conversations setting",
});

/** This phone's pick. */
export const lingerPref = pref.store;

/** Keeps the pick. */
export const keepLinger = (minutes: number) => pref.set({ minutes });

/** How long a hidden screen keeps its feed, or null for good. */
export const useLingerMs = (): number | null => lingerMs(useStore(lingerPref, (s) => s.minutes));
