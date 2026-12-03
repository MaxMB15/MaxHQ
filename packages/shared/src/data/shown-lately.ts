// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Whether a view hidden behind others still needs what it holds open. A
// view that stays mounted while hidden, like a background tab or a screen
// under another, keeps its agent's timeline open, and an open timeline
// keeps the agent's CLI running on its device. Letting the view go a while
// after it was hidden lets the device free that CLI once it idles.

import { useEffect, useState } from "react";

/** How long a hidden view keeps what it holds. */
export const HIDDEN_LINGER_MS = 10 * 60_000;

/** Follows whether a view is shown, and says whether it should stay mounted. */
export type ShownLately = {
	/** Whether the view should stay mounted. */
	readonly kept: () => boolean;
	/** Says whether the view is shown now. */
	readonly shown: (shown: boolean) => void;
	/** Stops the timer, for a view that's going. */
	readonly stop: () => void;
};

/**
 * Keeps a view mounted while it's shown and for `linger` after it was last
 * hidden, calling `changed` each time that flips.
 */
export const shownLately = (changed: () => void, linger = HIDDEN_LINGER_MS): ShownLately => {
	let kept = true;
	let timer: ReturnType<typeof setTimeout> | null = null;
	const stop = () => {
		if (timer) clearTimeout(timer);
		timer = null;
	};
	return {
		kept: () => kept,
		shown: (shown) => {
			if (shown) {
				stop();
				if (!kept) {
					kept = true;
					changed();
				}
				return;
			}
			if (!kept || timer) return;
			timer = setTimeout(() => {
				timer = null;
				kept = false;
				changed();
			}, linger);
		},
		stop,
	};
};

/**
 * Whether a view that is `shown` or not should stay mounted: while shown,
 * and for `linger` after it was last hidden.
 */
export const useShownLately = (shown: boolean, linger = HIDDEN_LINGER_MS): boolean => {
	const [, redraw] = useState(0);
	const [follow] = useState(() => shownLately(() => redraw((n) => n + 1), linger));
	useEffect(() => {
		follow.shown(shown);
	}, [follow, shown]);
	useEffect(() => follow.stop, [follow]);
	return shown || follow.kept();
};
