// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A setting of this app's that's on until you turn it off, such as Port
// prompts. It lives in localStorage, since it belongs to this Mac's view,
// and every window takes up the others' changes.

import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";

import type { Services } from "@/app/services";
import { t as translate } from "@maxhq/shared/i18n";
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
	const stores = new WeakMap<Services, StoreApi<{ readonly on: boolean }>>();

	const load = (): string | null => {
		try {
			return localStorage.getItem(key);
		} catch {
			return null;
		}
	};

	const storeOf = (services: Services) => {
		let store = stores.get(services);
		if (!store) {
			store = createStore(() => ({ on: readOnOff(load()) }));
			stores.set(services, store);
		}
		return store;
	};

	return {
		set: (services, on) => {
			storeOf(services).setState({ on });
			try {
				localStorage.setItem(key, writeOnOff(on));
			} catch (error) {
				console.warn(translate("Couldn't save {{what}}", { what: what() }), error);
			}
		},
		use: (services) => useStore(storeOf(services), (s) => s.on),
		watch: (services) => {
			const onStorage = (e: StorageEvent) => {
				if (e.key === key) storeOf(services).setState({ on: readOnOff(e.newValue) });
			};
			window.addEventListener("storage", onStorage);
			return () => window.removeEventListener("storage", onStorage);
		},
	};
};
