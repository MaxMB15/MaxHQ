// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Which run gate's card is open in the sidebar. The bell and a click on a
// notification open one from outside the sidebar, so the choice lives
// here rather than in the card's own state. Each ask counts, so asking
// for the card that's already open still brings it into view.

import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";

import type { Services } from "@/app/services";
import type { RunGateId } from "@maxhq/shared/bindings";

import { setPrefs } from "./prefs";

type RunGateOpen = {
	/** The gate whose card is open, or null for none. */
	readonly open: RunGateId | null;
	/** How many times a card was asked for, so each ask scrolls to it. */
	readonly asked: number;
};

const store = createStore<RunGateOpen>(() => ({ open: null, asked: 0 }));

/** Opens a gate's card and brings it into view. */
export const openRunGate = (id: RunGateId): void =>
	store.setState((state) => ({ open: id, asked: state.asked + 1 }));

/** Opens a gate's card, or closes it when it's the one open, as a click on its row does. */
export const toggleRunGate = (id: RunGateId): void =>
	store.setState((state) => ({ open: state.open === id ? null : id, asked: state.asked }));

/** Shows the sidebar and opens a gate's card in it, for the bell and a notification. */
export const showRunGate = (services: Services, id: RunGateId): void => {
	setPrefs(services, { open: true });
	openRunGate(id);
};

/** The gate whose card is open and how often one was asked for. */
export const useRunGateOpen = (): RunGateOpen => useStore(store, (state) => state);

/** The gate whose card is open now, outside React, as for tests. */
export const openRunGateNow = (): RunGateId | null => store.getState().open;

/** Closes every card, for tests. */
export const resetRunGateOpen = (): void => store.setState({ open: null, asked: 0 });
