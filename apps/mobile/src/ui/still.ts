// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Tells when a card has stood in one place long enough to take a tap. A
// card you answer goes, and the one under it moves up to where your finger
// is, so a second, impatient tap would answer a request you haven't read.

/** How long a card stands still before it takes taps. */
export const STILL_MS = 500;

/** A smaller move than this keeps the same button under a finger. */
const MOVED = 8;

export type Still = {
	/** Takes how far down its parent the card was laid out. */
	readonly laid: (y: number) => void;
	/** The card is gone. */
	readonly stop: () => void;
};

/** Calls `tell` as the card stops and starts taking taps. It takes none at first. */
export const createStill = (tell: (still: boolean) => void): Still => {
	let at: number | null = null;
	let timer: ReturnType<typeof setTimeout> | null = null;
	const stop = () => {
		if (timer !== null) clearTimeout(timer);
		timer = null;
	};
	return {
		laid: (y) => {
			if (at !== null && Math.abs(y - at) < MOVED) return;
			at = y;
			stop();
			tell(false);
			timer = setTimeout(() => {
				timer = null;
				tell(true);
			}, STILL_MS);
		},
		stop,
	};
};
