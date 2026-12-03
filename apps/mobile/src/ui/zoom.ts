// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The arithmetic behind Android's pinch-zoom (Zoomable.android.tsx). The
// content sits in the middle of its view, moved by a shift and scaled about
// its own middle, so a point `p` from the content's middle shows at
// `middle + shift + zoom * p`. Each function is a worklet, so the gestures
// run them on the UI thread, and plain arithmetic, so tests run them too.

export type Size = { readonly width: number; readonly height: number };

/** How far content `length` long, zoomed by `zoom`, moves either way in a view `view` long. */
export const reach = (length: number, zoom: number, view: number): number => {
	"worklet";
	return Math.max(0, (length * zoom - view) / 2);
};

/** `shift`, kept where the content still covers the view, or centered when it's smaller. */
export const clampShift = (shift: number, length: number, zoom: number, view: number): number => {
	"worklet";
	const most = reach(length, zoom, view);
	return Math.min(most, Math.max(-most, shift));
};

/**
 * The shift that keeps the content under the fingers there as a pinch zooms
 * from `before` to `after`: the point that was at `from` moves to `to`, both
 * measured from the view's middle. With `from` equal to `to` it zooms about
 * a fixed point.
 */
export const shiftAbout = (
	shift: number,
	before: number,
	after: number,
	from: number,
	to: number
): number => {
	"worklet";
	return to - (after / before) * (from - shift);
};

/** How far past its limits a pinch stretches before it springs back. */
export const STRETCH = 1.2;

/** A pinch's zoom, let past `least` and `most` only by the stretch. */
export const pinchZoom = (zoom: number, least: number, most: number): number => {
	"worklet";
	return Math.min(most * STRETCH, Math.max(least / STRETCH, zoom));
};

/** The zoom a pinch springs back to once the fingers lift. */
export const settleZoom = (zoom: number, least: number, most: number): number => {
	"worklet";
	return Math.min(most, Math.max(least, zoom));
};

/** How far a double tap zooms in from where the content starts. */
export const TAP_ZOOM = 2.5;

/** The zoom a double tap goes to: back out to `least` when zoomed in, else in, up to `most`. */
export const tapZoom = (zoom: number, least: number, most: number): number => {
	"worklet";
	return zoom > least * 1.01 ? least : Math.min(most, least * TAP_ZOOM);
};
