// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A setting of this app's that's on until you turn it off, such as Port
// prompts. It lives in localStorage, since it belongs to this Mac's view,
// and every window takes up the others' changes.

import { useStore } from "zustand";

import type { Services } from "@/app/services";
import { storageAt } from "@/lib/window-storage";
import { type KeptPref, keptPref } from "@maxhq/shared/lib/kept-pref";
import { perSource } from "@maxhq/shared/lib/per-source";
import { readOnOff, writeOnOff } from "@maxhq/shared/settings/on-off";

/** A setting to turn on and off. */
export type OnOffPref = {
	/** Turns it on or off and saves it. */
	readonly set: (services: Services, on: boolean) => void;
	/** Whether it's on. */
	readonly use: (services: Services) => boolean;
	/** Takes up what another window saves. Returns a function that stops. */
	readonly watch: (services: Services) => () => void;
};

/** The setting kept under `key`. `what` names it, for when it can't be saved. */
export const onOffPref = (key: string, what: () => string): OnOffPref => {
	const prefOf = perSource<Services, KeptPref<{ readonly on: boolean }>>(() =>
		keptPref({
			storage: storageAt(key),
			read: (text) => ({ on: readOnOff(text) }),
			write: ({ on }) => writeOnOff(on),
			what,
		})
	);
	return {
		set: (services, on) => prefOf(services).set({ on }),
		use: (services) => useStore(prefOf(services).store, (s) => s.on),
		watch: (services) => prefOf(services).follow(),
	};
};
