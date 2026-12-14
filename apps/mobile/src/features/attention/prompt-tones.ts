// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The colors a prompt's card and rows take on this phone: questions in
// green and actions in orange unless you picked others in Settings. The
// phone is dark only, so each takes the dark theme's color, and its text
// tone is the theme's own for the status colors the swatches share, or the
// color lightened halfway to white for any other, as those tones are.

import { type PromptColor, promptColorIn, type PromptPrefs } from "@maxhq/shared/actions/settings";

import { color } from "../../theme";

/** A prompt's accent, for its frame and icon, and the tone its words take on a tint of it. */
export type PromptTone = { readonly accent: string; readonly text: string };

/** The theme's text tones for the swatches that are its status colors. */
const TEXT: Partial<Record<PromptColor, string>> = {
	green: color.readyText,
	orange: color.actionText,
	amber: color.busyText,
	red: color.errorText,
};

/** A `#rrggbb` color moved `share` of the way to white. */
export const lighten = (hex: string, share: number): string => {
	const n = Number.parseInt(hex.slice(1), 16);
	const part = (shift: number) => {
		const value = (n >> shift) & 255;
		return Math.round(value + (255 - value) * share)
			.toString(16)
			.padStart(2, "0");
	};
	return `#${part(16)}${part(8)}${part(0)}`;
};

/** The accent and text tone for a picked color. */
export const toneOf = (picked: PromptColor): PromptTone => {
	const accent = promptColorIn(picked, "dark");
	return { accent, text: TEXT[picked] ?? lighten(accent, 0.5) };
};

/** The tones for questions and for actions. */
export const promptTones = (
	prefs: Pick<PromptPrefs, "question" | "action">
): { readonly question: PromptTone; readonly action: PromptTone } => ({
	question: toneOf(prefs.question),
	action: toneOf(prefs.action),
});
