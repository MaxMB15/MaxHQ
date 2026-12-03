// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The level an agent pill starts at, from the words typed just before it:
// "take over @Reviewer" suggests Control, "summarise @Reviewer" Read. Only
// the last clause counts, filler words just before the pill are skipped,
// and a negation just before the phrase keeps it at Read. Each language
// has its own lists, written for it rather than translated. No model call.
//
// Words after the pill aren't read, so a verb that splits around it, such
// as Dutch "neem @Reviewer over", stays at Read; you pick Control by hand.

import type { AccessLevel } from "../bindings";
import { LANGUAGES, type Language } from "../i18n";

/** What the words before a pill suggest. */
export type LevelSuggestion = {
	/** The level to start the pill at. */
	readonly level: AccessLevel;
	/** The phrase that matched, as its list writes it, or null for none. */
	readonly hit: string | null;
	/** Whether a negation before the phrase kept the pill at Read. */
	readonly negated: boolean;
};

/** One language's lists. */
type Rules = {
	/** Phrases that mean messaging or steering the agent that follows. */
	readonly phrases: readonly string[];
	/** Words to skip between the phrase and the pill. */
	readonly filler: readonly string[];
	/** Words that undo a phrase they come just before. */
	readonly negation: readonly string[];
	/**
	 * Whether a negation anywhere in the two words before the phrase counts,
	 * not only the last one, as French "ne prends pas le contrôle".
	 */
	readonly negationInLead?: boolean;
	/**
	 * Negations that follow the verb they undo, as French "n'arrête pas",
	 * so they come between the phrase and the pill.
	 */
	readonly negationAfter?: readonly string[];
};

/** The demo's lists, as the approved design has them. */
const EN: Rules = {
	phrases: [
		"control",
		"manage",
		"drive",
		"steer",
		"tell",
		"instruct",
		"message",
		"ping",
		"ask",
		"stop",
		"interrupt",
		"restart",
		"pause",
		"move",
		"take over",
		"take control of",
	],
	filler: ["this", "that", "the", "agent", "please", "now"],
	negation: ["don't", "dont", "never", "without", "not"],
};

const NL: Rules = {
	phrases: [
		"stop",
		"stoppen",
		"stuur",
		"aansturen",
		"bestuur",
		"besturen",
		"beheer",
		"beheren",
		"instrueer",
		"onderbreek",
		"onderbreken",
		"pauzeer",
		"pauzeren",
		"herstart",
		"herstarten",
		"verplaats",
		"verplaatsen",
		"vraag",
		"vragen",
		"vraag aan",
		"zeg tegen",
		"ping",
		"overnemen",
		"neem over",
		"controle over",
		"de controle over",
		"neem controle over",
		"neem de controle over",
		"stuur een bericht naar",
		"stuur een bericht aan",
	],
	filler: [
		"de",
		"het",
		"deze",
		"die",
		"dat",
		"agent",
		"alsjeblieft",
		"alstublieft",
		"aub",
		"nu",
		"even",
		"eens",
		"maar",
		"graag",
	],
	negation: ["niet", "nooit", "zonder", "geen"],
};

const DE: Rules = {
	phrases: [
		"übernimm",
		"übernehmen",
		"stopp",
		"stoppe",
		"stoppen",
		"anhalten",
		"unterbrich",
		"unterbrechen",
		"pausiere",
		"pausieren",
		"verschieb",
		"verschiebe",
		"verschieben",
		"steuer",
		"steuere",
		"steuern",
		"lenke",
		"verwalte",
		"sag",
		"frag",
		"frage",
		"fragen",
		"schick",
		"schicke",
		"schreib an",
		"schreibe an",
		"ping",
		"kontrolle über",
		"die kontrolle über",
		"übernimm die kontrolle über",
		"schick eine nachricht an",
	],
	filler: [
		"den",
		"die",
		"das",
		"dem",
		"diesen",
		"diese",
		"dieses",
		"agent",
		"agenten",
		"bitte",
		"jetzt",
		"mal",
		"doch",
		"kurz",
	],
	negation: ["nicht", "nie", "niemals", "ohne", "kein", "keine", "keinen"],
};

const FR: Rules = {
	phrases: [
		"arrête",
		"arrêtez",
		"arrêter",
		"stoppe",
		"stoppez",
		"stopper",
		"interromps",
		"interrompez",
		"interrompre",
		"redémarre",
		"redémarrez",
		"redémarrer",
		"relance",
		"relancez",
		"relancer",
		"déplace",
		"déplacez",
		"déplacer",
		"contrôle",
		"contrôlez",
		"contrôler",
		"pilote",
		"pilotez",
		"piloter",
		"dirige",
		"dirigez",
		"diriger",
		"gère",
		"gérez",
		"gérer",
		"demande",
		"demandez",
		"demander",
		"dis",
		"dites",
		"écris",
		"écrivez",
		"ping",
		"envoie un message",
		"envoyez un message",
		"prends le contrôle",
		"prenez le contrôle",
		"prendre le contrôle",
		"prends la main sur",
		"prenez la main sur",
		"prendre la main sur",
	],
	filler: [
		"le",
		"la",
		"les",
		"l'",
		"ce",
		"cet",
		"cette",
		"agent",
		"à",
		"au",
		"de",
		"du",
		"d'",
		"maintenant",
		"stp",
		"svp",
		"s'",
		"il",
		"te",
		"vous",
		"plaît",
	],
	negation: ["ne", "n'", "pas", "jamais", "sans"],
	negationInLead: true,
	negationAfter: ["pas", "jamais", "plus"],
};

const ES: Rules = {
	phrases: [
		"detén",
		"detener",
		"detengas",
		"parar",
		"pares",
		"interrumpe",
		"interrumpir",
		"interrumpas",
		"pausar",
		"pauses",
		"reinicia",
		"reiniciar",
		"reinicies",
		"mueve",
		"mover",
		"muevas",
		"controla",
		"controlar",
		"controles",
		"dirige",
		"dirigir",
		"dirijas",
		"gestiona",
		"gestionar",
		"maneja",
		"manejar",
		"pregunta",
		"preguntar",
		"pregúntale",
		"preguntes",
		"dile",
		"digas",
		"escribe",
		"escríbele",
		"escribas",
		"avisa",
		"avises",
		"ordena",
		"ping",
		"toma el control",
		"tome el control",
		"tomar el control",
		"tomes el control",
		"toma control",
		"envía un mensaje",
		"envíale un mensaje",
		"manda un mensaje",
		"mándale un mensaje",
	],
	filler: [
		"a",
		"al",
		"de",
		"del",
		"el",
		"la",
		"este",
		"esta",
		"ese",
		"esa",
		"agente",
		"por",
		"favor",
		"ahora",
		"ya",
	],
	negation: ["no", "nunca", "jamás", "sin"],
};

const RULES: Record<Language, Rules> = { en: EN, nl: NL, de: DE, fr: FR, es: ES };

/** Text in lower case without accents, so "Übernimm" and "ubernimm" match. */
const plain = (text: string): string =>
	text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replace(/[‘’ʼ]/g, "'");

/**
 * The words of `text`, with a one-letter elision split off its word, so
 * French "l'agent" reads as "l'" and "agent" and "don't" stays whole.
 */
const wordsOf = (text: string): string[] =>
	plain(text)
		.split(/[^\p{L}']+/u)
		.flatMap((word) => {
			const elided = /^(\p{L}')(\p{L}.*)$/u.exec(word);
			return elided ? [elided[1] as string, elided[2] as string] : [word];
		})
		.filter((word) => word !== "" && word !== "'");

/** A language's lists as plain words. */
type Plain = {
	readonly phrases: readonly { readonly listed: string; readonly words: readonly string[] }[];
	readonly filler: ReadonlySet<string>;
	readonly negation: ReadonlySet<string>;
	readonly negationInLead: boolean;
	readonly negationAfter: ReadonlySet<string>;
};

const plainRules = (rules: Rules): Plain => ({
	phrases: rules.phrases
		.map((listed) => ({ listed, words: wordsOf(listed) }))
		.sort((a, b) => b.words.length - a.words.length),
	filler: new Set(rules.filler.map(plain)),
	negation: new Set(rules.negation.map(plain)),
	negationInLead: rules.negationInLead ?? false,
	negationAfter: new Set((rules.negationAfter ?? []).map(plain)),
});

const PLAIN: Record<Language, Plain> = Object.fromEntries(
	LANGUAGES.map((language) => [language, plainRules(RULES[language])])
) as Record<Language, Plain>;

const READ: LevelSuggestion = { level: "read", hit: null, negated: false };

/** Whether `words` ends with `tail`. */
const endsWith = (words: readonly string[], tail: readonly string[]): boolean =>
	tail.length <= words.length &&
	tail.every((word, i) => words[words.length - tail.length + i] === word);

/** What one language's lists make of the words before a pill. */
const suggestIn = (rules: Plain, before: string): LevelSuggestion => {
	const clause = before.split(/[.!?;:\n¿¡]/).pop() ?? "";
	const words = wordsOf(clause);
	const dropFiller = () => {
		while (words.length > 0 && rules.filler.has(words[words.length - 1] as string)) words.pop();
	};
	dropFiller();
	let negatedAfter = false;
	if (words.length > 0 && rules.negationAfter.has(words[words.length - 1] as string)) {
		words.pop();
		dropFiller();
		negatedAfter = true;
	}
	const phrase = rules.phrases.find((p) => endsWith(words, p.words));
	if (!phrase) return READ;
	const lead = words.slice(
		Math.max(0, words.length - phrase.words.length - 2),
		-phrase.words.length
	);
	const negated =
		negatedAfter ||
		(rules.negationInLead
			? lead.some((word) => rules.negation.has(word))
			: rules.negation.has(lead[lead.length - 1] ?? ""));
	return { level: negated ? "read" : "control", hit: phrase.listed, negated };
};

/**
 * The level the words before a pill suggest. The reader's language is
 * read first, then the others, and the first one with a phrase decides,
 * so a message in English reads right in a Dutch interface.
 */
export const suggestLevel = (before: string, language: Language): LevelSuggestion => {
	for (const each of [language, ...LANGUAGES.filter((other) => other !== language)]) {
		const found = suggestIn(PLAIN[each], before);
		if (found.hit !== null) return found;
	}
	return READ;
};
