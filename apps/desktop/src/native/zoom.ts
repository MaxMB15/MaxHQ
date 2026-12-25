// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// How much larger the webview draws the page than its CSS pixels say. The
// system counts in points, so a place that goes to it or comes from it, such
// as a drop, a menu or the room for the window's buttons, takes this in.

let factor = 1;

/** The factor now, 1 at the usual size. */
export const zoom = (): number => factor;

/** Notes the factor the webview was given, for the page and for `--zoom` in its styles. */
export const setZoom = (next: number): void => {
	factor = next;
	document.documentElement.style.setProperty("--zoom", String(next));
};
