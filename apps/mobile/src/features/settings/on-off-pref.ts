// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A setting of this phone's that's on until you turn it off, such as Port
// prompts. It stays in a file in the app's documents, as the send button's
// pick does.

import { useStore } from "zustand";

import { keptPref } from "@maxhq/shared/lib/kept-pref";
import { readOnOff, writeOnOff } from "@maxhq/shared/settings/on-off";

import { documentStorage } from "../../platform/storage";

/** A setting to turn on and off. */
export type OnOffPref = {
	/** Turns it on or off and keeps it. */
	readonly set: (on: boolean) => void;
	/** Whether it's on. */
	readonly use: () => boolean;
};

/** The setting kept in the file `name`. */
export const onOffPref = (name: string): OnOffPref => {
	const pref = keptPref<{ readonly on: boolean }>({
		storage: documentStorage(name),
		read: (text) => ({ on: readOnOff(text?.trim() ?? null) }),
		write: ({ on }) => writeOnOff(on),
		what: () => name,
	});
	return {
		set: (on) => pref.set({ on }),
		use: () => useStore(pref.store, (s) => s.on),
	};
};
