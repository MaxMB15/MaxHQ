// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Whether the window's command palette is open. ⌘K opens it and closes it
// again.

import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";

import { type Services, useServices } from "@/app/services";
import { goOnPurpose } from "@/lib/meant-keys";

type PaletteState = {
	readonly open: boolean;
	/** What had focus when it opened, which gets it back. */
	readonly from: HTMLElement | null;
};

const stores = new WeakMap<Services, StoreApi<PaletteState>>();

const paletteOf = (services: Services): StoreApi<PaletteState> => {
	let store = stores.get(services);
	if (!store) {
		store = createStore<PaletteState>(() => ({ open: false, from: null }));
		stores.set(services, store);
	}
	return store;
};

/** Opens the palette, or closes it when it's open. */
export const togglePalette = (services: Services): void => {
	if (paletteOf(services).getState().open) return closePalette(services);
	const at = document.activeElement;
	const from = at instanceof HTMLElement && at !== document.body ? at : null;
	// So Return opens its first line at once.
	goOnPurpose();
	paletteOf(services).setState({ open: true, from });
};

/** What gets focus when the palette closes, or false when nothing had it or it's gone. */
export const focusedBefore = (services: Services): HTMLElement | false => {
	const { from } = paletteOf(services).getState();
	return from?.isConnected ? from : false;
};

/** Closes the palette. */
export const closePalette = (services: Services): void =>
	paletteOf(services).setState({ open: false });

/** Whether the palette is open. */
export const usePaletteOpen = (): boolean => useStore(paletteOf(useServices()), (s) => s.open);
