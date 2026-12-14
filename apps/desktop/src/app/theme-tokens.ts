// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A theme's tokens as the loaded stylesheet gives them, whichever theme
// the window shows, so a preview can draw a card in the other one: a box
// that takes them as its own variables lays every color under it out in
// that theme. The page's theme blocks name the theme in their selector.

import type { CSSProperties } from "react";

import type { Theme } from "@maxhq/shared/theme/theme";

const found = new Map<Theme, Readonly<Record<string, string>>>();

// Every style rule in a sheet, those inside layers and media too.
const rulesOf = function* (rules: CSSRuleList): Generator<CSSStyleRule> {
	for (const rule of Array.from(rules)) {
		if (rule instanceof CSSStyleRule) yield rule;
		else if ("cssRules" in rule) yield* rulesOf((rule as CSSGroupingRule).cssRules);
	}
};

const read = (theme: Theme): Record<string, string> => {
	const tokens: Record<string, string> = {};
	const marker = `[data-theme="${theme}"]`;
	for (const sheet of Array.from(document.styleSheets)) {
		let rules: CSSRuleList;
		try {
			rules = sheet.cssRules;
		} catch {
			// A sheet from elsewhere keeps its rules to itself.
			continue;
		}
		for (const rule of rulesOf(rules)) {
			if (!rule.selectorText.includes(marker)) continue;
			for (const name of Array.from(rule.style)) {
				if (name.startsWith("--")) tokens[name] = rule.style.getPropertyValue(name).trim();
			}
		}
	}
	return tokens;
};

/**
 * The custom properties of `theme`'s block, by name. Empty where the page
 * has no stylesheet, as in a test. Read once, since the sheet doesn't
 * change while the app runs.
 */
export const themeTokens = (theme: Theme): Readonly<Record<string, string>> => {
	const known = found.get(theme);
	if (known) return known;
	const tokens = typeof document === "undefined" ? {} : read(theme);
	if (Object.keys(tokens).length > 0) found.set(theme, tokens);
	return tokens;
};

/** A box's style that shows what's inside it in `theme`. */
export const themeStyle = (theme: Theme): CSSProperties =>
	({ ...themeTokens(theme), colorScheme: theme }) as CSSProperties;
