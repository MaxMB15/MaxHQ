// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Which of the app's languages a text is in, told by its small words. The
// agent answers in the language you write in, whatever the app shows, so
// the setting can't say it. Short and mixed texts read as English.

import type { Language } from "../i18n";

const WORDS: Readonly<Record<Language, readonly string[]>> = {
	en: "the and is are to of in it that this you for with should i want do on be not or".split(
		" "
	),
	nl: "de het een en is zijn van in dat die je ik niet wil voor met op er zal welke ook naar".split(
		" "
	),
	de: "der die das und ist sind ein eine nicht ich soll zu mit für auf den im wie es wir du sie".split(
		" "
	),
	fr: "le la les et est sont un une des que je tu vous pour dans ne pas il du sur ce veux".split(
		" "
	),
	es: "el la los las y es son un una que de en no lo para con se por quieres está del cuál".split(
		" "
	),
};

const LANGUAGES = Object.keys(WORDS) as Language[];

/** The app language `text` reads as, or English when none stands out. */
export const languageOf = (text: string): Language => {
	const words = text.toLowerCase().match(/\p{L}+/gu) ?? [];
	let best: Language = "en";
	let most = 0;
	for (const language of LANGUAGES) {
		const known = new Set(WORDS[language]);
		const count = words.filter((word) => known.has(word)).length;
		if (count > most) {
			best = language;
			most = count;
		}
	}
	return best;
};
