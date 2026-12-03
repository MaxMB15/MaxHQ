// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { createContext, useContext } from "react";
import type { Locale } from "./routes";

/** A language's strings, keyed by the English text. */
export type Dict = Record<string, string>;

export type Args = Record<string, string | number>;
export type Translate = (key: string, args?: Args) => string;

/**
 * Stands in for a string a language lacks. The prerender test looks for it,
 * so a missing string fails the build's tests rather than reach a page.
 */
export const MISSING = "⟦missing⟧";

export const translator =
	(dict: Dict): Translate =>
	(key, args) => {
		const text = dict[key];
		const base = text ? text : `${MISSING} ${key}`;
		if (!args) return base;
		return base.replace(/{{\s*(\w+)\s*}}/g, (match, name: string) =>
			name in args ? String(args[name]) : match
		);
	};

export type I18n = { locale: Locale; t: Translate };

export const I18nContext = createContext<I18n>({ locale: "en", t: translator({}) });

export const useI18n = (): I18n => useContext(I18nContext);

/**
 * Splits a translated string on its `<b>…</b>` parts, so a sentence that
 * stresses a word keeps the word where each language puts it.
 */
export const boldParts = (text: string): { text: string; bold: boolean }[] =>
	text
		.split(/(<b>.*?<\/b>)/)
		.filter(Boolean)
		.map((part) =>
			part.startsWith("<b>")
				? { text: part.slice(3, -4), bold: true }
				: { text: part, bold: false }
		);
