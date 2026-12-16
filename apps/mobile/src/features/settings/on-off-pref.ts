// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A setting of this phone's that's on until you turn it off, such as Port
// prompts. It stays in a file in the app's documents, as the send button's
// pick does.

import { File, Paths } from "expo-file-system";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";

import { readOnOff, writeOnOff } from "@maxhq/shared/settings/on-off";

/** A setting to turn on and off. */
export type OnOffPref = {
	/** Turns it on or off and keeps it. */
	readonly set: (on: boolean) => void;
	/** Whether it's on. */
	readonly use: () => boolean;
};

/** The setting kept in the file `name`. */
export const onOffPref = (name: string): OnOffPref => {
	const kept = () => new File(Paths.document, name);

	const load = (): boolean => {
		try {
			const file = kept();
			return readOnOff(file.exists ? file.textSync().trim() : null);
		} catch {
			return readOnOff(null);
		}
	};

	const store = createStore<{ readonly on: boolean }>(() => ({ on: load() }));
	return {
		set: (on) => {
			store.setState({ on });
			try {
				kept().write(writeOnOff(on));
			} catch {
				// Kept for this run only; the next launch has it on again.
			}
		},
		use: () => useStore(store, (s) => s.on),
	};
};
