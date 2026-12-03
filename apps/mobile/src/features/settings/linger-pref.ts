// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// How long a screen you can't see keeps its agent's feed, in minutes with
// 0 for never. It's about this phone's memory, so it stays in a file in
// the app's documents, as the composer's pick does.

import { File, Paths } from "expo-file-system";
import { createStore, useStore } from "zustand";

import { lingerMs, lingerOf } from "@maxhq/shared/settings/linger";

const kept = () => new File(Paths.document, "hidden-linger.txt");

const load = (): number => {
	try {
		const file = kept();
		return lingerOf(file.exists ? file.textSync() : null);
	} catch {
		return lingerOf(null);
	}
};

/** This phone's pick. */
export const lingerPref = createStore<{ readonly minutes: number }>(() => ({ minutes: load() }));

/** Keeps the pick. */
export const keepLinger = (minutes: number) => {
	lingerPref.setState({ minutes });
	try {
		kept().write(String(minutes));
	} catch {
		// Kept for this run only; the next launch waits the default again.
	}
};

/** How long a hidden screen keeps its feed, or null for good. */
export const useLingerMs = (): number | null => lingerMs(useStore(lingerPref, (s) => s.minutes));
