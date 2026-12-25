// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The tour gives the focus to the next step's control by itself, often right
// after a Return on its card or on the button that started it. A second one,
// or the first held down, was never meant for that control, which may start
// an agent or send a request. So keys that press leave it alone for a moment.

import { useEffect } from "react";

import { TOUR_CARD } from "./mark";

/** How long what just got the focus is safe from a second press, in milliseconds. */
export const SETTLE_MS = 500;

const PRESSES = new Set(["Enter", " "]);

let handedAt = -Infinity;

/** Notes that the tour gave the focus away, without a key of yours that asks for it. */
export const handedOver = (): void => {
	handedAt = Date.now();
};

/** Keeps a second press, and one that's held down, from what the tour gave the focus. */
export const useOnePress = (): void => {
	useEffect(() => {
		let downAt = -Infinity;
		let onCard = false;
		const onKey = (e: KeyboardEvent) => {
			if (!PRESSES.has(e.key)) return;
			const inCard = document.activeElement?.closest(`[${TOUR_CARD}]`) != null;
			const now = Date.now();
			const stray = e.repeat
				? onCard || handedAt >= downAt
				: !inCard && now - handedAt < SETTLE_MS;
			if (!e.repeat) {
				downAt = now;
				onCard = inCard;
			}
			if (!stray) return;
			e.preventDefault();
			e.stopImmediatePropagation();
		};
		window.addEventListener("keydown", onKey, true);
		return () => window.removeEventListener("keydown", onKey, true);
	}, []);
};
