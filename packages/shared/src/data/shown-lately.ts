// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Whether a view hidden behind others still needs what it holds open. A
// view that stays mounted while hidden, like a background tab or a screen
// under another, keeps its agent's timeline open, which holds the feed in
// the app's memory, and on a device from before watching, keeps the
// agent's CLI running. Letting the view go a while after it was hidden
// frees both. How long is each app's setting (settings/linger.ts).

import { useEffect, useState } from "react";

import { DEFAULT_LINGER_MINUTES } from "../settings/linger";

/** How long a hidden view keeps what it holds, unless the setting says otherwise. */
export const HIDDEN_LINGER_MS = DEFAULT_LINGER_MINUTES * 60_000;

/** Follows whether a view is shown, and says whether it should stay mounted. */
export type ShownLately = {
	/** Whether the view should stay mounted. */
	readonly kept: () => boolean;
	/** Says whether the view is shown now. */
	readonly shown: (shown: boolean) => void;
	/**
	 * Changes how long it waits, or never with `null`. A view hidden now
	 * waits the new time from the change.
	 */
	readonly linger: (linger: number | null) => void;
	/** Stops the timer, for a view that's going. */
	readonly stop: () => void;
};

/**
 * Keeps a view mounted while it's shown and for `linger` after it was last
 * hidden, or for good with `null`, calling `changed` each time that flips.
 */
export const shownLately = (
	changed: () => void,
	linger: number | null = HIDDEN_LINGER_MS
): ShownLately => {
	let kept = true;
	let hidden = false;
	let wait = linger;
	let timer: ReturnType<typeof setTimeout> | null = null;
	const clear = () => {
		if (timer) clearTimeout(timer);
		timer = null;
	};
	// Waits from now, while the view is hidden and still kept.
	const start = () => {
		clear();
		if (!hidden || !kept || wait === null) return;
		timer = setTimeout(() => {
			timer = null;
			kept = false;
			changed();
		}, wait);
	};
	return {
		kept: () => kept,
		shown: (shown) => {
			if (shown) {
				hidden = false;
				clear();
				if (!kept) {
					kept = true;
					changed();
				}
				return;
			}
			if (hidden) return;
			hidden = true;
			start();
		},
		linger: (next) => {
			if (next === wait) return;
			wait = next;
			start();
		},
		// Forgets it was hidden too, so a view mounted again starts over.
		stop: () => {
			hidden = false;
			clear();
		},
	};
};

/**
 * Whether a view that is `shown` or not should stay mounted: while shown,
 * and for `linger` after it was last hidden, or for good with `null`.
 */
export const useShownLately = (
	shown: boolean,
	linger: number | null = HIDDEN_LINGER_MS
): boolean => {
	const [, redraw] = useState(0);
	const [follow] = useState(() => shownLately(() => redraw((n) => n + 1), linger));
	useEffect(() => {
		follow.linger(linger);
	}, [follow, linger]);
	useEffect(() => {
		follow.shown(shown);
	}, [follow, shown]);
	useEffect(() => follow.stop, [follow]);
	return shown || follow.kept();
};
