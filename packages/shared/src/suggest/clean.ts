// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Whether what the model wrote is worth showing. A poor guess costs you a
// look and a small model makes them, so anything doubtful shows nothing.
// The main test is whose words they are: a suggestion speaks for you, so it
// may say only what the agent's question asks, with the small words any
// reply has. A made-up answer fails it, and so does a text the agent read
// somewhere, whatever it says.

import type { Ask } from "./ask";
import { NOTHING } from "./examples";
import { akin, isJoint, isUsual, words, wordsAt } from "./words";

/** The longest suggestion, in characters and in words. */
const MAX_CHARS = 140;
const MAX_WORDS = 22;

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

/** A yes and nothing else, which you type faster than you read it. */
const BARE_YES = /^(?:yes|sure|ja|oui|s[ií])\W*$/iu;

/** A refusal, which is only worth suggesting once you typed it yourself. */
const REFUSAL = /^(?:no|nope|don't|nee|niet|nein|nicht|non)\b/iu;

/** An answer that needs no more words, in the app's languages. */
const GO_ON =
	/(?:continue|go on|go ahead|keep going|ga door|ga verder|weiter|continuez?|sigue|adelante)$/iu;

/**
 * A suggestion up to where it says something the question doesn't. A small
 * model often answers well and then goes on, as in `yes, add a test to be
 * safe`, so it's cut where a sentence can end, before that word. Null when
 * what's left says nothing of the question.
 */
const asAsked = (text: string, { question, language }: Ask, typed: string): string | null => {
	const known = [...new Set([...words(question), ...words(typed)])];
	const isKnown = (word: string) => known.some((each) => akin(word, each));
	const said = wordsAt(text);
	const strange = said.findIndex(({ word }) => !isUsual(word, language) && !isKnown(word));
	if (strange === -1) return text;
	for (let end = strange; end > 0; end -= 1) {
		const { word, at } = said[end]!;
		const before = text.slice(0, at).trimEnd();
		if (!isJoint(word, language) && !/[,;:.]$/u.test(before)) continue;
		const left = before.replace(/[,;:.]+$/u, "");
		const tells = said
			.slice(0, end)
			.some((each) => !isUsual(each.word, language) && isKnown(each.word));
		return tells || GO_ON.test(left) ? left : null;
	}
	return null;
};

/**
 * What to show of the model's answer, or null for nothing. With words
 * already typed, it gives what comes after them.
 */
export const cleanSuggestion = (raw: string, ask: Ask, typed: string): string | null => {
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
	if (start === "" && REFUSAL.test(said)) return null;
	const asked = asAsked(text, ask, typed);
	if (asked === null || asked.trim() === "") return null;
	return start === "" && BARE_YES.test(asked.trim()) ? null : asked;
};
