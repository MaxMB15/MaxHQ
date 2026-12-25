// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What an agent's reply asks you, read from its end, for the model that
// suggests your answer. Only the agent's own words count: code, quoted
// blocks, tables and long quotations are someone else's text, such as a
// file or a web page the agent read, so they never reach the model. A reply
// that asks and offers nothing gives null, and so does a question only you
// can answer, and then no model runs.

import { Lexer, type Token, type Tokens } from "marked";

import type { Language } from "../i18n";
import { languageOf } from "./language";

/** The most the model reads of a reply. A small model answers the end of a text best. */
export const ASK_CHARS = 1200;

/** A quotation this long is someone else's text, not a name or a button's label. */
const LONG_QUOTE = /(["“„«])(?:(?!["”“»])[\s\S]){40,}?["”“»]/gu;

/** A link's words without its address, and code spans and emphasis without their marks. */
const inline = (tokens: readonly Token[] | undefined, fallback: string): string => {
	if (!tokens) return fallback;
	return tokens
		.map((token) => {
			switch (token.type) {
				case "html":
				case "image":
					return "";
				case "br":
					return "\n";
				case "codespan":
				case "escape":
					return (token as Tokens.Codespan).text;
				default:
					return inline(
						"tokens" in token ? token.tokens : undefined,
						"text" in token ? String(token.text) : token.raw
					);
			}
		})
		.join("");
};

const listText = (list: Tokens.List): string =>
	list.items
		.map((item, index) => {
			const mark = list.ordered ? `${Number(list.start || 1) + index}.` : "-";
			const text = item.tokens
				.map((token) => blockText(token))
				.filter((part) => part !== "")
				.join(" ");
			return `${mark} ${text}`;
		})
		.join("\n");

/** A block in the agent's own words, or nothing for a block that holds other text. */
const blockText = (token: Token): string => {
	switch (token.type) {
		case "paragraph":
		case "text":
		case "heading":
			return inline(token.tokens, String(token.text ?? "")).trim();
		case "list":
			return listText(token as Tokens.List);
		default:
			return "";
	}
};

/** Words that offer or wait for something without a question mark, in the app's languages. */
const OFFERS =
	/\b(?:let me know|tell me|say the word|if you(?:'d)? (?:like|want)|i can (?:also )?|next (?:step|up|would|is|comes)|up to you|laat (?:me |het |maar )+weten|zeg het (?:maar|me)|als je wilt|ik kan (?:ook )?|volgende stap|sag(?:en sie)? (?:mir )?bescheid|wenn du (?:willst|möchtest)|wenn sie möchten|ich kann (?:auch )?|nächste[rn]? schritt|dis-moi|dites-moi|si tu veux|si vous (?:le )?(?:voulez|souhaitez)|je peux (?:aussi )?|prochaine étape|dime|dígame|avísame|si quieres|si lo (?:deseas|prefieres)|puedo (?:también )?|siguiente paso)/iu;

/** Words that say which answer the agent would pick, in the app's languages. */
const PREFERS =
	/(?:recommend|\bi(?:'d| would)\b|my (?:pick|suggestion|preference)|i (?:suggest|prefer|think so)|lean towards|aanbevol|aanrad|raad .{0,24}\baan\b|\bik zou\b|mijn voorkeur|empf(?:ehl|ohl|iehl)|\bich würde\b|mein vorschlag|recommand|je (?:commencerais|dirais|ferais|prendrais|choisirais|propose|préfère)|recom(?:iend|end)|\byo (?:empezaría|diría|haría|elegiría)|también lo haría|propongo)/iu;

/** Each language's question words, and its word between two answers to pick from. */
const OPEN_WORDS: Readonly<Record<Language, readonly [starts: string, or: string]>> = {
	en: ["(?:and |but )?(?:what|which|who|whose|when|where|how|why)", "or"],
	nl: ["(?:en |maar )?(?:wat|welke?|wie|wiens|wanneer|waar|hoe|waarom)", "of"],
	de: ["(?:und |aber )?(?:was|welche[rsnm]?|wer|wem|wen|wie|wann|wo|warum)", "oder"],
	fr: ["(?:et )?(?:(?:à |de )?quel(?:le)?s?|que|qui|quand|où|comment|pourquoi|combien)", "ou"],
	es: [
		"(?:y )?(?:(?:para |a |de )?(?:qué|cuál(?:es)?|quién(?:es)?)|cuándo|dónde|cómo|cuántos?)",
		"o",
	],
};

/** Whether a question leaves the answer to you: it asks what, or gives two to pick from. */
const isOpen = (question: string): boolean => {
	const [starts, or] = OPEN_WORDS[languageOf(question)];
	return new RegExp(`^[¿\\s]*${starts}(?!\\p{L})|(?<!\\p{L})${or}(?!\\p{L})`, "iu").test(
		question
	);
};

/** A question that asks you to do something, which a yes would only hand back. */
const ASKS_YOU =
	/(?<!\p{L})(?:(?:can|could|would|will) you|(?:kun|kan|zou) (?:je|jij|u)|kunt u|(?:kannst|könntest) du|(?:können|könnten) sie|peux-tu|pourrais-tu|pouvez-vous|pourriez-vous|puedes|podrías|podría usted)(?!\p{L})(?! (?:like|want))/iu;

/** The last question in a text, or null when it has none. */
const lastQuestion = (text: string): string | null =>
	/[^.!?？\n]*[?？](?=[^?？]*$)/u.exec(text)?.[0].trim() ?? null;

/**
 * Whether there's an answer the agent's own words give: it offers
 * something, asks for a yes, or says what it would pick itself. A question
 * only you can answer has none, and neither has one that asks you to act.
 */
const answerable = (blocks: readonly string[]): boolean => {
	const end = blocks.slice(-3).join("\n");
	const question = lastQuestion(end);
	if (question === null) return OFFERS.test(end) || PREFERS.test(end);
	if (ASKS_YOU.test(question)) return false;
	return !isOpen(question) || PREFERS.test(blocks.join("\n"));
};

/**
 * The end of a reply in the agent's own words, or null when nothing in it
 * has an answer to suggest.
 */
export const askOf = (reply: string): string | null => {
	const blocks: string[] = [];
	for (const token of Lexer.lex(reply)) {
		const text = blockText(token).replace(LONG_QUOTE, "$1…$1");
		if (text !== "") blocks.push(text);
	}
	const kept: string[] = [];
	let length = 0;
	for (let at = blocks.length - 1; at >= 0; at -= 1) {
		const block = blocks[at]!;
		length += block.length;
		if (kept.length > 0 && length > ASK_CHARS) break;
		kept.unshift(block);
	}
	if (!answerable(kept)) return null;
	// One block past the limit keeps its end, where the question is.
	return kept.join("\n\n").slice(-ASK_CHARS);
};
