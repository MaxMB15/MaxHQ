// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// How much larger the webview draws the page than its CSS pixels say. The
// system counts in points, so a place that goes to it or comes from it, such
// as a drop, a menu or the room for the window's buttons, takes this in. The
// styles can also read how long one of the screen's own pixels is, for what
// has to come out equally wide each time, such as the squares of a calendar.

let factor = 1;

/** The factor now, 1 at the usual size. */
export const zoom = (): number => factor;

// Matches while the page is on a screen with the same pixels, once watched.
let sameScreen: MediaQueryList | null = null;
let asked = "";

// Gives the styles the length of one of the screen's pixels. The page's ratio
// takes the factor in. So does `resolution` in Chromium, but not in WebKit,
// so the query asks for either.
const noteDevicePixel = (): void => {
	const ratio = window.devicePixelRatio;
	const query = `(resolution: ${ratio}dppx), (resolution: ${ratio / factor}dppx)`;
	if (query === asked) return;
	asked = query;
	document.documentElement.style.setProperty("--device-pixel", `${1 / ratio}px`);
	sameScreen?.removeEventListener("change", noteDevicePixel);
	sameScreen = window.matchMedia(query);
	sameScreen.addEventListener("change", noteDevicePixel);
};

/**
 * Keeps `--device-pixel`, one of the screen's pixels in the page's own, in
 * the styles as the size changes or the window goes to another screen.
 */
export const watchDevicePixel = (): void => {
	noteDevicePixel();
	window.addEventListener("resize", noteDevicePixel);
};

/** Notes the factor the webview was given, for the page and for `--zoom` in its styles. */
export const setZoom = (next: number): void => {
	factor = next;
	document.documentElement.style.setProperty("--zoom", String(next));
	if (sameScreen) noteDevicePixel();
};
