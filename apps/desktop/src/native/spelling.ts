// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Spell check that follows the system: its languages, its learned words
// and Ignore Spelling. The composer underlines what `checkSpelling` finds
// and opens `spellingMenu` on a right click. macOS and Windows check with
// their own spell checkers, and Linux with the Hunspell dictionaries the
// distribution installs.

import { t } from "@maxhq/shared/i18n";
import type {
	MissingDictionary,
	Misspelling,
	PageItem,
	SpellingChoice,
} from "@maxhq/shared/bindings";
import { commands } from "@/data/tauri-commands";

import { unwrap } from "./failure";
import { inApp, onMac } from "./platform";

/**
 * Whether spell check comes from the system, which it does in the app.
 * Where it doesn't, `checkSpelling` finds nothing, so turn on the text
 * area's own `spellcheck` instead.
 */
export const hasNativeSpelling = (): boolean => inApp();

/**
 * Whether the system can also correct words as you type, which only macOS
 * does, through the webview's own spell check.
 */
export const correctsSpelling = (): boolean => inApp() && onMac();

/**
 * The languages you use that no installed dictionary checks, with the
 * package that adds each. Only Linux leaves dictionaries to you, so it's
 * empty everywhere else.
 */
export const missingDictionaries = (): Promise<MissingDictionary[]> =>
	inApp() ? unwrap(commands.missingDictionaries()) : Promise.resolve([]);

/**
 * The misspelled words in `text`. Offsets count UTF-16 code units, the
 * same as `String.prototype.slice`. English and Dutch can share a
 * message. A 2,000 word message takes
 * about 40 ms, so check after a pause in typing rather than on every key.
 * Empty outside the app.
 */
export const checkSpelling = (text: string): Promise<Misspelling[]> =>
	inApp() ? unwrap(commands.checkSpelling(text)) : Promise.resolve([]);

/**
 * Shows the native spelling menu at a point in the webview, such as a
 * `contextmenu` event's `clientX` and `clientY`. Pass the misspelling under
 * the pointer for guesses, Ignore Spelling and Learn Spelling, or null for
 * a menu with only Cut, Copy and Paste. `page` adds items of the page's own
 * after those, and picking one resolves with its index for the page to
 * carry out.
 * Resolves once the menu closes. After `ignored` or `learned`, check the
 * text again.
 */
export const spellingMenu = (
	misspelling: Misspelling | null,
	at: { readonly x: number; readonly y: number },
	page?: PageItem[]
): Promise<SpellingChoice> =>
	inApp()
		? unwrap(
				commands.spellingMenu(
					misspelling?.word ?? null,
					misspelling?.language ?? null,
					{
						x: at.x,
						y: at.y,
					},
					{
						no_guesses: t("No Guesses Found"),
						ignore: t("Ignore Spelling"),
						learn: t("Learn Spelling"),
						cut: t("Cut"),
						copy: t("Copy"),
						paste: t("Paste"),
						...(page ? { page } : {}),
					}
				)
			)
		: Promise.resolve({ kind: "none" });

export type { MissingDictionary, Misspelling, PageItem, SpellingChoice };
