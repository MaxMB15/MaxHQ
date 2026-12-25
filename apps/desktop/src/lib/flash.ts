// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

/** Lights an element up for a moment, so the eye finds what a search or a click led to. */
export const flash = (element: Element): void => {
	const lit = "color-mix(in srgb, var(--primary) 18%, transparent)";
	element.animate?.([{ backgroundColor: lit }, { backgroundColor: "transparent" }], {
		duration: 1600,
		easing: "ease-in",
	});
};
