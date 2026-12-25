// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The CLIs you update by hand and hid from the sidebar's capsule, each until
// a version newer than the one that's out now. They're kept on this
// computer, in localStorage, which can throw or hold anything, so a read
// that fails hides nothing.

import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";

import type { Services } from "@/app/services";
import type { ByHandCli } from "@maxhq/shared/fleet/update-view";

/** The storage key. */
export const HIDDEN_CLIS_KEY = "maxhq.hidden-clis";

// How many it keeps, the newest: a key is over once its version is.
const MOST = 50;

const load = (): ReadonlySet<string> => {
	try {
		const saved: unknown = JSON.parse(localStorage.getItem(HIDDEN_CLIS_KEY) ?? "[]");
		return new Set(Array.isArray(saved) ? saved.filter((key) => typeof key === "string") : []);
	} catch {
		return new Set();
	}
};

const stores = new WeakMap<Services, StoreApi<{ readonly keys: ReadonlySet<string> }>>();

const hiddenOf = (services: Services) => {
	let store = stores.get(services);
	if (!store) {
		store = createStore(() => ({ keys: load() }));
		stores.set(services, store);
	}
	return store;
};

/** The keys of the CLIs you hid. */
export const useHiddenClis = (services: Services): ReadonlySet<string> =>
	useStore(hiddenOf(services), (s) => s.keys);

/** Hides these until a newer version of each is out. */
export const hideClis = (services: Services, clis: readonly ByHandCli[]): void => {
	const store = hiddenOf(services);
	const keys = [...store.getState().keys, ...clis.map(({ key }) => key)].slice(-MOST);
	store.setState({ keys: new Set(keys) });
	try {
		localStorage.setItem(HIDDEN_CLIS_KEY, JSON.stringify(keys));
	} catch (error) {
		console.warn("Couldn't save which CLIs are hidden", error);
	}
};
