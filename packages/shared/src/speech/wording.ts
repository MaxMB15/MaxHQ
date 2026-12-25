// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What the dialog and Settings say about a speech model.

import { formatList, LANGUAGES, languageName, t } from "../i18n";

/**
 * The languages a model knows: "English only", or how many with the ones
 * the app itself speaks named. Nothing when the model doesn't say.
 */
export const languagesText = (languages: readonly string[]): string | null => {
	const [only] = languages;
	if (only === undefined) return null;
	if (languages.length === 1) return t("{{language}} only", { language: languageName(only) });
	const known = LANGUAGES.filter((each) => languages.includes(each)).map(languageName);
	return known.length === 0
		? t("{{number}} languages", { number: languages.length })
		: t("{{number}} languages, with {{languages}}", {
				number: languages.length,
				languages: formatList(known),
			});
};

/** How far a download is, from 0 to 1. */
export const partDone = ({ done, total }: { done: number; total: number }): number =>
	total > 0 ? Math.min(1, done / total) : 0;
