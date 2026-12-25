// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// When a screen's banner may say the phone reaches none of its devices.
// MaxHQ closes its links as it leaves the screen, and they take a moment to
// come back, so a banner that showed at once would push every button down
// and let them jump back up each time you open the app.

import { createStore, type StoreApi } from "zustand/vanilla";

/** How long the phone goes without a device before the banner says so. */
export const BANNER_WAIT_MS = 3_000;

export type BannerWait = {
	/** Whether the wait is over. */
	readonly over: StoreApi<boolean>;
	/** Takes whether the phone reaches none of its devices now. */
	readonly without: (none: boolean) => void;
	/** Takes whether the app is on screen. Coming back, its links get their moment again. */
	readonly onScreen: (on: boolean) => void;
};

/**
 * One wait for the whole app, so going to another screen doesn't start it
 * again. `on` says whether the app is on screen as it starts, which one that
 * a push woke isn't.
 */
export const createBannerWait = (on = true): BannerWait => {
	const over = createStore<boolean>(() => false);
	let none = false;
	let timer: ReturnType<typeof setTimeout> | null = null;
	const restart = () => {
		if (timer !== null) clearTimeout(timer);
		over.setState(false, true);
		timer = none && on ? setTimeout(() => over.setState(true, true), BANNER_WAIT_MS) : null;
	};
	return {
		over,
		without: (now) => {
			if (now === none) return;
			none = now;
			restart();
		},
		onScreen: (now) => {
			if (now === on) return;
			on = now;
			restart();
		},
	};
};
