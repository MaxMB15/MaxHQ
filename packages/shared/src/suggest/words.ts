// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The words of a suggestion that say something, told from the ones any
// reply has. What a suggestion says has to come from what the agent asked.

import type { Language } from "../i18n";

/**
 * The words any reply may have, in each of the app's languages: the small
 * ones, and what you say to agree or to let an agent go on.
 */
const USUAL: Readonly<Record<Language, string>> = {
	en: "a an the and or but so if as at by for from in into of off on out over then than to up with without i you we me my your our it its he she him her they them their this that these those there here is are was be been do does did done can could will would should shall may want need have has had not no yes sure okay ok please thanks both all any each one ones just only also too now first next later before after until again already still go going ahead continue keep make start begin use using try pick choose prefer take get let know tell say option options agree agreed fine good great right sounds works work working change changes branch am i'm i'd i'll i've it's that's let's don't isn't sound how what which who when where why",
	nl: "de het een en of maar dus als aan bij door voor van in op uit over om te tot naar met zonder ik jij je u wij we mij me mijn jouw uw ons onze hem haar ze zij hun die dat deze dit daar er hier is zijn was wordt worden ben doe doen gedaan kan kun kunt wil zal zou mag moet niet geen nee ja graag prima oké ok bedankt allebei beide alles elk alleen ook nu eerst dan daarna later voordat nog al weer ga gaan verder mee doorgaan maak begin start gebruik neem kies houd laat weten zeg optie opties eens akkoord goed werk wijziging wijzigingen branch bent moeten zullen welke wat wie waar hoe lijkt vind vindt",
	de: "der die das den dem des ein eine einen einem einer und oder aber also wenn als an am auf aus bei beim durch für im in ins mit nach ohne über um unter von vom vor zu zum zur ich du sie wir mir mich dir dich mein dein ihr ihre uns unser ihm ihn es er diese dieser dieses diesen da hier ist sind war wird werden sein hat habe haben kann kannst können will willst soll sollen sollte würde darf muss nicht kein keine nein ja gerne gern bitte danke okay ok beide beidem beides alle alles jede nur auch jetzt zuerst erst dann danach später bevor noch schon wieder weiter mach mache machen fang fange starte nutze nimm wähle behalte lass sag option optionen einverstanden gut passt arbeit änderung änderungen branch bin bist welche welchen welcher welches was wie wo möchte möchtest könnte könnten finde",
	fr: "le la les l un une des du de d et ou mais donc si à au aux avec sans dans en par pour sur sous vers chez je tu il elle on nous vous ils elles me te se moi toi lui leur mon ton son ma ta sa mes tes ses notre votre nos vos ce cet cette ces ça ca cela y est sont était être été fais fait faire peux peut veux veut dois doit va vas vas-y aller non oui merci s'il plaît accord ok deux tous tout toutes chaque seulement aussi maintenant d'abord abord ensuite puis après avant encore déjà continue commence utilise prends garde choisis laisse dis option options bien bon parfait travail modification modifications changement changements branche ne pas suis es ai as a ont quel quelle quels quelles lequel laquelle lesquels préfères préférez préfère irait",
	es: "el la los las lo un una unos unas y e o u pero si al a ante con sin de del en entre hacia hasta para por sobre yo tú usted él ella nosotros me te se le les mi tu su mis tus sus nuestro este esta esto estos estas ese esa eso esos esas ahí aquí es son era ser está están estar he ha haz hazlo hacer puedo puede quiero quiere debe voy va vamos no sí claro vale gracias ambos ambas dos todo todos toda todas cada solo sólo también ahora primero luego después antes todavía ya sigue adelante empieza usa toma elige deja di opción opciones acuerdo bien bueno perfecto prefiero trabajo cambio cambios rama soy eres cuál cuáles qué cómo prefieres prefiere parece parecen has",
};

/** The words before which a sentence can end, in each language. */
const JOINTS: Readonly<Record<Language, string>> = {
	en: "and or but with without to for in into on at by from of so then after before until because",
	nl: "en of maar met zonder om voor in op bij door van naar tot zodat daarna nadat voordat omdat",
	de: "und oder aber mit ohne um für in im auf bei durch von nach zu zum zur damit dann nachdem bevor weil",
	fr: "et ou mais avec sans pour dans en sur par de du des à au aux puis après avant car",
	es: "y o pero con sin para en sobre por de del a al luego después antes porque",
};

/** Lower case, without the accents that come and go with a verb's form. */
const plain = (text: string): string =>
	text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replace(/’/gu, "'");

/** One word, with the hyphens and apostrophes in it. */
const WORD = /[\p{L}\p{N}](?:[\p{L}\p{N}]|['-](?=[\p{L}\p{N}]))*/gu;

/** A word of a text, as it's compared, and where it starts. */
export type Word = { readonly word: string; readonly at: number };

/** The words of a text, as they're compared. French puts small words before others with an apostrophe. */
export const wordsAt = (text: string): Word[] =>
	[...text.replace(/’/gu, "'").matchAll(WORD)].map((match) => ({
		word: plain(match[0]).replace(/^(?:[cdjlmnst]|qu)'/u, ""),
		at: match.index,
	}));

export const words = (text: string): string[] => wordsAt(text).map(({ word }) => word);

const setOf = (lists: Readonly<Record<Language, string>>): Record<Language, Set<string>> => {
	const sets = Object.entries(lists).map(([language, list]) => [
		language,
		new Set(plain(list).split(" ")),
	]);
	return Object.fromEntries(sets) as Record<Language, Set<string>>;
};

const USUAL_SETS = setOf(USUAL);
const JOINT_SETS = setOf(JOINTS);

/** Whether a word says nothing of its own, in `language`. */
export const isUsual = (word: string, language: Language): boolean =>
	USUAL_SETS[language].has(word);

/** Whether a sentence can end before a word, in `language`. */
export const isJoint = (word: string, language: Language): boolean =>
	JOINT_SETS[language].has(word);

/** How much of the start two words share. */
const shared = (a: string, b: string): number => {
	let at = 0;
	while (at < a.length && at < b.length && a[at] === b[at]) at += 1;
	return at;
};

/**
 * Whether two words are forms of one, such as `delete` and `deleting`, or
 * `breng` and `uitbrengen`, where the verb's first part stands apart.
 */
export const akin = (word: string, other: string): boolean => {
	if (word === other) return true;
	if (/\p{N}/u.test(word)) return false;
	const least = Math.min(word.length, other.length);
	if (least < 4) return false;
	const enough = least === 4 ? 3 : Math.max(4, Math.ceil(least * 0.6));
	return shared(word, other) >= enough || other.includes(word);
};
