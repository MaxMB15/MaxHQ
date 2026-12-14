// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The colors a prompt picked in Settings shows in: the mark itself, for a
// card's edge, its tint and a row's dot, and a tone of it for text, mixed
// toward white on a dark theme and toward black on a light one until it
// reads on the theme's ground. A pick left at its default keeps the
// theme's own tones, so nothing changes until you change it.

import { contrast, parseColor, type Rgba } from "../theme/contrast";
import type { Theme } from "../theme/theme";
import { DEFAULT_PROMPT_PREFS, promptColorIn, type PromptPrefs } from "./settings";

/** The least contrast text needs on its ground, as WCAG asks. */
const TEXT = 4.5;

const WHITE: Rgba = { r: 1, g: 1, b: 1, a: 1 };
const BLACK: Rgba = { r: 0, g: 0, b: 0, a: 1 };

// Where the mix starts, close to how far the themes' own text tones sit
// from their marks, so a picked color's words look like the defaults'.
const START: Record<Theme, number> = { dark: 0.45, light: 0.2 };

const mix = (from: Rgba, to: Rgba, share: number): Rgba => ({
	r: from.r + (to.r - from.r) * share,
	g: from.g + (to.g - from.g) * share,
	b: from.b + (to.b - from.b) * share,
	a: 1,
});

const hexOf = ({ r, g, b }: Rgba): string =>
	`#${[r, g, b]
		.map((channel) =>
			Math.round(Math.min(1, Math.max(0, channel)) * 255)
				.toString(16)
				.padStart(2, "0")
		)
		.join("")}`;

/**
 * A tone of `color` for words on `ground` in `theme`: the color mixed
 * toward white on a dark theme, or black on a light one, as little as
 * makes it readable. A color it can't read stays as it is.
 */
export const textTone = (color: string, theme: Theme, ground: string): string => {
	const base = parseColor(color);
	const under = parseColor(ground);
	if (!base || !under) return color;
	const toward = theme === "dark" ? WHITE : BLACK;
	for (let step = 0; step <= 20; step++) {
		const share = Math.min(1, START[theme] + step * 0.05);
		const tone = mix(base, toward, share);
		if (contrast(tone, under) >= TEXT || share === 1) return hexOf(tone);
	}
	return hexOf(toward);
};

/** Which prompt a color is for. */
export type PromptSlot = "question" | "action";

/** The prompts, in the order Settings shows them. */
export const PROMPT_SLOTS: readonly PromptSlot[] = ["question", "action"];

/**
 * The variables a page's root takes for the picks: for each prompt and
 * theme its mark and its text tone, as `--pick-question-dark` and
 * `--pick-question-text-dark`, or null for a pick at its default, which
 * leaves the theme's own. `grounds` is each theme's page color, which the
 * text tone has to read on.
 */
export const pickVars = (
	prefs: PromptPrefs,
	grounds: Readonly<Record<Theme, string>>
): Readonly<Record<string, string | null>> => {
	const vars: Record<string, string | null> = {};
	for (const slot of PROMPT_SLOTS) {
		const kept = prefs[slot] === DEFAULT_PROMPT_PREFS[slot];
		for (const theme of ["dark", "light"] as const) {
			const color = promptColorIn(prefs[slot], theme);
			vars[`--pick-${slot}-${theme}`] = kept ? null : color;
			vars[`--pick-${slot}-text-${theme}`] = kept
				? null
				: textTone(color, theme, grounds[theme]);
		}
	}
	return vars;
};
