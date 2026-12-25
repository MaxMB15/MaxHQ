// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What an agent's reply asks you, read from its end, for the model that
// suggests your answer. Only the agent's own words count: code, quoted
// blocks, tables and anything in quotation marks are someone else's text,
// such as a file or a web page the agent read, so they never reach the
// model. A reply that asks and offers nothing gives null, and so does a
// question only you can answer, and then no model runs.
//
// It runs on the window's own thread, so it splits a reply into blocks
// only, reads those from the end, and cuts each to its last part before any
// pattern looks at it.

import { Lexer, type Token, type Tokens } from "marked";

import type { Language } from "../i18n";
import { languageOf } from "./language";
import { withoutQuotes } from "./quotes";
import { isUsual, words } from "./words";

/** The most the model reads of a reply. A small model answers the end of a text best. */
export const ASK_CHARS = 1200;

/** What an agent asks. */
export type Ask = {
	/** The end of its reply, for the model to read. */
	readonly text: string;
	/**
	 * The words an answer may use: the question's, and where it only points
	 * at something, as `Which one?` does, the options and what the agent
	 * says it would do.
	 */
	readonly question: string;
	/** The language it's in, told from the whole text, since a question can be one word. */
	readonly language: Language;
};

/** A link's words without its address, and code and emphasis without their marks. */
const inline = (tokens: readonly Token[]): string =>
	tokens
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
					return "tokens" in token && token.tokens
						? inline(token.tokens)
						: "text" in token
							? String(token.text)
							: token.raw;
			}
		})
		.join("");

/** The end of a paragraph's source in the agent's own words. */
const ownText = (source: string): string =>
	inline(Lexer.lexInline(withoutQuotes(source).slice(-ASK_CHARS))).trim();

/** The end of a list, with each item's own mark. */
const listText = (list: Tokens.List): string => {
	const lines: string[] = [];
	let length = 0;
	for (let at = list.items.length - 1; at >= 0 && length < ASK_CHARS; at -= 1) {
		const mark = list.ordered ? `${Number(list.start || 1) + at}.` : "-";
		const text = (list.items[at]?.tokens ?? [])
			.map((token) => blockText(token))
			.filter((part) => part !== "")
			.join(" ");
		lines.unshift(`${mark} ${text}`);
		length += text.length;
	}
	return lines.join("\n");
};

/** A block in the agent's own words, or nothing for a block that holds other text. */
const blockText = (token: Token): string => {
	switch (token.type) {
		case "paragraph":
		case "text":
		case "heading":
			return ownText(String(token.text ?? ""));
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
	fr: [
		"(?:et )?(?:(?:à |de )?(?:la|le|les)?quel(?:le)?s?|que|qui|quand|où|comment|pourquoi|combien)",
		"ou",
	],
	es: [
		"(?:y )?(?:(?:para |a |de )?(?:qué|cuál(?:es)?|quién(?:es)?)|cuándo|dónde|cómo|cuántos?)",
		"o",
	],
};

/** Whether a question leaves the answer to you: it asks what, or gives two to pick from. */
const isOpen = (question: string, language: Language): boolean => {
	const [starts, or] = OPEN_WORDS[language];
	return new RegExp(
		`(?:^|[,:;] )[¿\\s]*${starts}(?!\\p{L})|(?<!\\p{L})${or}(?!\\p{L})`,
		"iu"
	).test(question);
};

/** A question that asks you to do something, which a yes would only hand back. */
const ASKS_YOU =
	/(?<!\p{L})(?:(?:can|could|would|will) you|(?:kun|kan|zou) (?:je|jij|u)|kunt u|(?:kannst|könntest) du|(?:können|könnten) sie|peux-tu|pourrais-tu|pouvez-vous|pourriez-vous|puedes|podrías|podría usted)(?!\p{L})(?! (?:like|want))/iu;

/** A block of a reply, and whether it's a list. */
type Block = { readonly text: string; readonly list: boolean };

/** One sentence and the block it's in. */
type Sentence = { readonly text: string; readonly block: Block };

const sentencesOf = (blocks: readonly Block[]): Sentence[] =>
	blocks.flatMap((block) =>
		block.text
			.split(/(?<=[.!?？])\s+|\n+/u)
			.filter((text) => text.trim() !== "")
			.map((text) => ({ text: text.trim(), block }))
	);

/** The last sentence that passes, or undefined. */
const lastOf = (
	sentences: readonly Sentence[],
	passes: (text: string) => boolean
): Sentence | undefined => sentences.filter(({ text }) => passes(text)).at(-1);

/** Whether a sentence names nothing an answer could be about, as `Shall I?` does. */
const onlyPoints = (text: string, language: Language): boolean =>
	words(text).every((word) => isUsual(word, language));

const hints = (text: string): boolean => OFFERS.test(text) || PREFERS.test(text);

/** Words before something the agent could do, in the app's languages. */
const COULD = /\b(?:if i|als ik|wenn ich|si je|si lo)\b/iu;

/**
 * The words an answer may use, or null when the agent's own words hold no
 * answer. They do when it offers something, asks for a yes, or says what it
 * would pick itself. They don't for a question only you can answer, or one
 * that asks you to act.
 */
const questionOf = (blocks: readonly Block[], language: Language): string | null => {
	const end = blocks.slice(-3);
	const sentences = sentencesOf(end);
	const question = lastOf(sentences, (text) => /[?？]\W*$/u.test(text));
	const asked = question ?? lastOf(sentences, hints);
	if (asked === undefined) return null;
	const open = question !== undefined && isOpen(question.text, language);
	if (question !== undefined) {
		if (ASKS_YOU.test(question.text)) return null;
		if (open && !sentencesOf(blocks).some(({ text }) => PREFERS.test(text))) return null;
	}
	// Questions in a list are asked together, so the whole list is the question.
	if (asked.block.list) return asked.block.text;
	if (!open && !onlyPoints(asked.text, language)) return asked.text;
	return [
		...end.filter(({ list }) => list).map(({ text }) => text),
		...sentencesOf(blocks)
			.filter(({ text }) => hints(text) || COULD.test(text))
			.map(({ text }) => text),
		asked.text,
	].join("\n");
};

/** What the end of a reply asks, or null when nothing in it has an answer to suggest. */
export const askOf = (reply: string): Ask | null => {
	const tokens = new Lexer().blockTokens(reply);
	const kept: Block[] = [];
	let length = 0;
	for (let at = tokens.length - 1; at >= 0; at -= 1) {
		const token = tokens[at]!;
		const text = blockText(token);
		if (text === "") continue;
		length += text.length;
		if (kept.length > 0 && length > ASK_CHARS) break;
		kept.unshift({ text, list: token.type === "list" });
	}
	const text = kept
		.map((block) => block.text)
		.join("\n\n")
		.slice(-ASK_CHARS);
	const language = languageOf(text);
	const question = questionOf(kept, language);
	return question === null ? null : { text, question, language };
};
