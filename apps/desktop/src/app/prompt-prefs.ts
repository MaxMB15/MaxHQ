// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// This Mac's picks for the cards and rows that wait on you: the colors of
// questions and actions, how long a new action's row pulses, and what
// Later offers. They live in localStorage beside the theme, and every
// window takes up a pick another saves. The stylesheet reads the colors
// from --pick- variables on the page's root, which are set only for a
// color other than the default, so both themes follow without a repaint
// from here.

import { useStore } from "zustand";

import { storageAt } from "@/lib/window-storage";
import { pickVars } from "@maxhq/shared/actions/colors";
import { PROMPT_PREFS_KEY, type PromptPrefs, promptPrefsOf } from "@maxhq/shared/actions/settings";
import { keptPref } from "@maxhq/shared/lib/kept-pref";
import type { Theme } from "@maxhq/shared/theme/theme";

import { themeTokens } from "./theme-tokens";

// Each theme's page color, which a picked color's words have to read on.
// Where the stylesheet can't say, as in a test, the words take the color
// as it is.
const groundOf = (theme: Theme): string => themeTokens(theme)["--background"] ?? "";

const pref = keptPref<PromptPrefs>({
	storage: storageAt(PROMPT_PREFS_KEY),
	read: (text) => promptPrefsOf(text === null ? null : JSON.parse(text)),
	write: JSON.stringify,
	what: () => "the prompt colors",
});

/** Puts the picks' colors on the page's root. */
const paint = (prefs: PromptPrefs): void => {
	const { style } = document.documentElement;
	const grounds = { dark: groundOf("dark"), light: groundOf("light") };
	for (const [name, value] of Object.entries(pickVars(prefs, grounds))) {
		if (value === null) style.removeProperty(name);
		else style.setProperty(name, value);
	}
};
pref.store.subscribe(paint);

/** Changes the picks and saves them. */
export const setPromptPrefs = (prefs: PromptPrefs): void => pref.set(prefs);

/**
 * Shows the saved picks and keeps them up as another window saves its
 * own. Returns a function that stops.
 */
export const watchPromptPrefs = (): (() => void) => {
	paint(promptPrefs());
	return pref.follow();
};

/** The picks, or a part of them. */
export const usePromptPrefs = <T = PromptPrefs>(
	pick: (prefs: PromptPrefs) => T = (p) => p as T
): T => useStore(pref.store, pick);

/** The picks now, outside React. */
export const promptPrefs = (): PromptPrefs => pref.store.getState();
