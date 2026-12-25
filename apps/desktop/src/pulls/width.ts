// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// How wide you dragged the pull request panel on this Mac. Until you do, it
// takes under half of the main area, up to DEFAULT_WIDTH.

import { createStore } from "zustand/vanilla";

/** The storage key. */
export const PULL_WIDTH_KEY = "maxhq.pull-width";

/** The narrowest the panel goes. */
export const MIN_WIDTH = 340;
/** What stays beside the panel for the agent or the list it's open next to. */
export const ROOM_BESIDE = 340;
/** The widest the panel is until you drag it, for a diff's lines of about 90 letters. */
export const DEFAULT_WIDTH = 760;

/** The panel's width in pixels, or null for the default. */
type PullWidth = { readonly width: number | null };

const load = (): number | null => {
	try {
		const saved = Number(localStorage.getItem(PULL_WIDTH_KEY));
		return Number.isFinite(saved) && saved >= MIN_WIDTH ? Math.round(saved) : null;
	} catch {
		return null;
	}
};

/** The panel's width in this window. */
export const pullWidth = createStore<PullWidth>(() => ({ width: load() }));

/** Shows a width, no narrower than the panel's least nor wider than `room` leaves. */
export const showWidth = (width: number, room: number): void =>
	pullWidth.setState({
		width: Math.round(Math.max(MIN_WIDTH, Math.min(width, room - ROOM_BESIDE))),
	});

/** Keeps the width that shows, also for the next window. */
export const keepWidth = (): void => {
	const { width } = pullWidth.getState();
	try {
		if (width === null) localStorage.removeItem(PULL_WIDTH_KEY);
		else localStorage.setItem(PULL_WIDTH_KEY, String(width));
	} catch (error) {
		console.warn("Couldn't save the pull request panel's width", error);
	}
};
