// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Things a row of the conversation asks for that can take a while, such as
// a fork. How the last try went is kept by key outside the row that shows
// it, so it's still there when the row scrolls back, and a second press
// while one runs does nothing.

import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";

import type { DataSource } from "../data/source";
import { reasonOf } from "../lib/outcome";

/** A try on its way, or why the last one came to nothing. */
export type Attempt =
	{ readonly state: "working" } | { readonly state: "failed"; readonly reason: string };

/** One kind of try, by key, for each data source. */
export type Attempts = {
	/**
	 * Does `work` under its key and gives what it made. Null when it throws,
	 * with the reason kept for the row, and when one runs under the key
	 * already.
	 */
	readonly run: <T>(source: DataSource, key: string, work: () => Promise<T>) => Promise<T | null>;
	/** How the last try under the key stands, or null when there's nothing to say. */
	readonly useAttempt: (source: DataSource, key: string) => Attempt | null;
};

type Held = ReadonlyMap<string, Attempt>;

export const createAttempts = (): Attempts => {
	const stores = new WeakMap<DataSource, StoreApi<Held>>();

	const storeOf = (source: DataSource): StoreApi<Held> => {
		let store = stores.get(source);
		if (!store) {
			store = createStore<Held>(() => new Map());
			stores.set(source, store);
		}
		return store;
	};

	return {
		run: async (source, key, work) => {
			const store = storeOf(source);
			if (store.getState().get(key)?.state === "working") return null;
			const put = (attempt: Attempt | null) => {
				const next = new Map(store.getState());
				if (attempt) next.set(key, attempt);
				else next.delete(key);
				store.setState(next, true);
			};
			put({ state: "working" });
			try {
				const made = await work();
				put(null);
				return made;
			} catch (error) {
				put({ state: "failed", reason: reasonOf(error) });
				return null;
			}
		},
		useAttempt: (source, key) => useStore(storeOf(source), (held) => held.get(key) ?? null),
	};
};
