// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Whether what the model wrote is worth showing. A poor guess costs you a
// look and a small model makes them, so anything doubtful shows nothing.
// The main test is that a suggestion is made of the agent's own words: the
// ones it asked with, plus the few words any reply has. A made-up answer
// fails it, and so does text the reply only quoted, which `askOf` leaves
// out before the model reads it.

import type { Language } from "../i18n";
import { NOTHING } from "./examples";
import { languageOf } from "./language";

/** The longest suggestion, in characters and in words. */
const MAX_CHARS = 140;
const MAX_WORDS = 22;

/** The words of a reply that needn't come from the agent, as the start of each. */
const REPLY_WORDS: Readonly<Record<Language, string>> = {
	en: "yes sure okay please both option first then also with that this them those these start continue going keep make sounds good fine ahead choose pick prefer need want before after until later just only commit push merge open apply check checks work works working changes",
	nl: "graag prima allebei beide optie eerst daarna ook deze door verder ga gaan doe maak kies neem houd voeg voer start begin alleen nog voor akkoord goed",
	de: "bitte gerne beide beidem option zuerst dann auch diese weiter mach mache nimm fang starte behalte füge führe öffne nur noch erst einverstanden passt gut",
	fr: "oui merci d'accord deux option abord ensuite aussi cette avec continue fais prends garde commence ajoute pars choisis seulement avant après vas bien parfait",
	es: "vale ambas ambos dos opción primero luego también esta este con sigue hazlo toma elige empieza añade solo antes después adelante bien perfecto prefiero",
};

/** The agent's voice, or a reply that talks about being one. */
const AGENT_VOICE =
	/\b(I'll|I’ll|I will|I've|I’ve|I have (?:now|already)|let me know|would you like|do you want|here(?:'|’)s|as an ai)\b|^(?:sure|okay|done)[,!.]? I\b/iu;

/**
 * A yes that then says it in the agent's place, as in `oui, je le fais`,
 * since the agent asked it that way. In Spanish the verb alone says who:
 * `lo publico` and `publicaré` are the agent's, and `publícalo` is yours.
 */
const IN_ITS_PLACE = [
	/^oui,? (?:je\b|j'|(?:(?:le|la|les) )?\p{L}+rais\b)/iu,
	/^ja,? (?:ik (?:zal|ga|doe)|ich (?:werde|mache))\b/iu,
	/^s[ií],? (?:lo|la|los|las|le|les) \p{L}+[oé](?!\p{L})/iu,
	/^s[ií],? (?!prefiero|quiero|todo|claro|correcto|perfecto|bueno)\p{L}+(?:(?<![aeiouáéíóúzn]l)o|ré)(?!\p{L})/iu,
];

/** A yes, in the app's languages. */
const AGREES = /^(?:yes|sure|ja|oui|s[ií])(?!\p{L})/iu;

/** A yes and nothing else, which you type faster than you read it. */
const BARE_YES = /^(?:yes|sure|ja|oui|s[ií])[.!]?$/iu;

/** A refusal, which is only worth suggesting once you typed it yourself. */
const REFUSAL = /^(?:no|nope|don't|nee|niet|nein|nicht|non)\b/iu;

/** The words of a text in lower case, without the accents that come and go with a verb's form. */
const words = (text: string): string[] =>
	text
		.toLowerCase()
		.normalize("NFD")
		.replace(/\p{M}/gu, "")
		.match(/[\p{L}\p{N}][\p{L}\p{N}'’]*/gu) ?? [];

/** How much of the start two words share. */
const shared = (a: string, b: string): number => {
	let at = 0;
	while (at < a.length && at < b.length && a[at] === b[at]) at += 1;
	return at;
};

/** Whether two words are forms of one, such as `delete` and `deleting`. */
const akin = (word: string, other: string): boolean =>
	word === other ||
	shared(word, other) >= Math.max(4, Math.ceil(Math.min(word.length, other.length) * 0.6));

/**
 * Whether a suggestion keeps to what the agent said: each number in it, and
 * at least two thirds of its other words that carry meaning. A yes may add
 * one word of its own next to one of the agent's.
 */
const grounded = (text: string, ask: string, typed: string): boolean => {
	const known = [...new Set([...words(ask), ...words(typed)])];
	const usual = words(REPLY_WORDS[languageOf(ask)]);
	let checked = 0;
	let strange = 0;
	for (const word of words(text)) {
		const number = /\p{N}/u.test(word);
		if (
			number
				? known.includes(word)
				: word.length < 4 || usual.some((each) => akin(word, each))
		)
			continue;
		checked += 1;
		if (known.some((each) => akin(word, each))) continue;
		if (number) return false;
		strange += 1;
	}
	return strange * 3 <= checked || (strange === 1 && checked === 2 && AGREES.test(text));
};

/**
 * What to show of the model's answer, or null for nothing. With words
 * already typed, it gives what comes after them.
 */
export const cleanSuggestion = (
	raw: string,
	{ ask, typed }: { readonly ask: string; readonly typed: string }
): string | null => {
	const start = typed.trim().toLowerCase();
	let text = (raw.replace(/^\s*\n/u, "").split("\n")[0] ?? "").trimEnd();
	if (start === "") text = text.trim().replace(/^["“„«](.*)["”“»]$/u, "$1");
	// Some models write the whole line again rather than go on with it.
	else if (text.trim().toLowerCase().startsWith(start)) text = text.trim().slice(start.length);
	// After a space you typed, it goes on with a word.
	if (/\s$/u.test(typed)) text = text.replace(/^[\s,.;:]+/u, "");
	const said = text.trim();
	// A dash, or signs without a word in them.
	if (said === NOTHING || !/\p{L}|\p{N}/u.test(said)) return null;
	if (said.length > MAX_CHARS || words(said).length > MAX_WORDS) return null;
	// A reply is words for the agent: never a command, a menu's sign or a link.
	if (start === "" && /^[/!@#$€£]/u.test(said)) return null;
	if (/https?:\/\/|\?$/iu.test(said)) return null;
	if (AGENT_VOICE.test(said) || IN_ITS_PLACE.some((pattern) => pattern.test(said))) return null;
	if (start === "" && (REFUSAL.test(said) || BARE_YES.test(said))) return null;
	if (!grounded(said, ask, typed)) return null;
	return text;
};
