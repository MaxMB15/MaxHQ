// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// How dictated text joins what's already in a box. A speech model writes
// every recording as sentences of its own, so spoken into the middle of one
// it would bring a capital and a period along, and no spaces.

/** Text before the caret that takes no space after it, such as a bracket, a slash or an @. */
const JOINS_ON = /[\s([{'"‘“«¿¡/\\@#~$=_-]$/u;

/** Text after the caret that takes a space before it. A pill reads as an object mark. */
const NEEDS_SPACE = /^[\p{L}\p{N}([{'"‘“«@#$`\u{fffc}]/u;

/** What a sentence can start after: nothing, a new line, or the end of another. */
const STARTS_SENTENCE = /(?:^|\n\s*|[.!?:…]["'”’)\]]*\s*|(?:^|\n)\s*(?:[-*>]|\d+[.)])\s+)$/u;

/**
 * Words that carry a capital only at the start of a sentence, in the
 * languages the app speaks. Any other word keeps its capital, since it may
 * be a name, and in German a noun.
 */
const PLAIN = new Set(
	(
		"a after also an and as at because but can could do does don't first for from has have how if in " +
		"is it it's its just let let's like make maybe my no not now of on or our please should so that " +
		"the then there these they this to use we what when where which while why with yes you your " +
		"add change check fix keep open push remove run show start stop tell try update write " +
		"de een het en maar of als dan dat die dit is ik je kan kun wil met niet ook om voor van naar op " +
		"der die das ein eine und aber oder wenn dann dass ich du wir kann kannst mit nicht auch für von " +
		"le la les un une et mais ou si que qui ce cette je tu nous on peux pas aussi pour avec dans " +
		"el los las una y pero o cuando entonces este esta yo tú nosotros puedes no también para con en"
	).split(" ")
);

/** `text` as it lands between `before` and `after`, with the spaces and capitals the sentence around it needs. */
export const landing = (before: string, after: string, text: string): string => {
	let words = text.trim();
	if (words === "") return "";
	const starts = STARTS_SENTENCE.test(before);
	if (!starts) {
		const first = /^\p{Lu}[\p{Ll}'’]*(?=\s|[,.!?]|$)/u.exec(words)?.[0];
		if (first !== undefined && PLAIN.has(first.toLowerCase().replace("’", "'"))) {
			words = first.toLowerCase() + words.slice(first.length);
		}
	}
	// The sentence goes on after the caret, or has its own end there.
	const goesOn = /^\s*[\p{Ll}\p{N}]/u.test(after) || /^\s*[.,;:!?)\]]/u.test(after);
	if (goesOn) words = words.replace(/(?<!\.)\.$/u, "");
	const lead = before === "" || JOINS_ON.test(before) ? "" : " ";
	const tail = NEEDS_SPACE.test(after) ? " " : "";
	return lead + words + tail;
};
