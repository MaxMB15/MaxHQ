// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The failed setup commands whose line above the composer you dismissed, by
// their card in the timeline. They live in localStorage, so a line you
// dismissed stays away after a restart. Only the newest are kept, and one
// that fails again has a card of its own.

import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";

import type { ItemId } from "@maxhq/shared/bindings";

/** The storage key. */
export const SETUPS_KEY = "maxhq.dismissed-setups";

/** How many are kept. */
const KEPT = 50;

const read = (): readonly ItemId[] => {
	try {
		const value: unknown = JSON.parse(localStorage.getItem(SETUPS_KEY) ?? "[]");
		return Array.isArray(value) ? value.filter((id) => typeof id === "string") : [];
	} catch {
		return [];
	}
};

const store = createStore<{ readonly dismissed: readonly ItemId[] }>(() => ({
	dismissed: read(),
}));

/** Dismisses the line about the setup command with this card. */
export const dismissSetup = (card: ItemId): void => {
	const dismissed = [card, ...read().filter((id) => id !== card)].slice(0, KEPT);
	store.setState({ dismissed });
	try {
		localStorage.setItem(SETUPS_KEY, JSON.stringify(dismissed));
	} catch (error) {
		console.warn("Couldn't save which setup lines you dismissed", error);
	}
};

/** Whether you dismissed it. */
export const useDismissedSetup = (card: ItemId | null): boolean =>
	useStore(store, (s) => card !== null && s.dismissed.includes(card));
