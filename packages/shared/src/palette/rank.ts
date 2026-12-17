// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What the command palette finds. Its lists come in as sources, one for
// agents, one for projects and so on, so another list is one more source.
// An entry matches when every word you typed is in its title, the text
// beside it or its terms, ignoring case and accents. A word that starts the
// title counts most, then one that starts a word of it, then the rest.
//
// Folding case and accents costs far more than looking for a word, so
// `indexPalette` does it once for a list and a search only compares.

import { fold, searchWords } from "../lib/words";

/** The lists a search looks through, which also head its groups. */
export type PaletteSourceId = "agent" | "project" | "note" | "device" | "command" | "setting";

/** A heading of the palette: a list, one of the two it opens with, or the messages the devices found. */
export type PaletteGroupId = PaletteSourceId | "needs" | "recent" | "message";

/** One line of the palette. */
export type PaletteEntry<T> = {
	/**
	 * Names the entry. Entries that lead to the same place share a key, and
	 * a search shows the first of them that matches.
	 */
	readonly key: string;
	readonly title: string;
	/** What tells it apart, shown after the title, or nothing. */
	readonly detail: string;
	/** Words it's found by that the line doesn't show, such as a setting's labels. */
	readonly terms: readonly string[];
	/** A few words at the line's end, such as a command's key. Not searched. */
	readonly hint?: string;
	/** A piece of a message under the title, with the words that matched marked. */
	readonly excerpt?: readonly { readonly text: string; readonly hit: boolean }[];
	/** Whether it's a command the palette offers before you type. */
	readonly common?: boolean;
	/** What picking it does. */
	readonly target: T;
};

/** One list the palette looks through, in the order it lists them. */
export type PaletteSource<T> = {
	readonly id: PaletteSourceId;
	readonly entries: readonly PaletteEntry<T>[];
};

/** A heading and the lines under it. */
export type PaletteGroup<T> = {
	readonly id: PaletteGroupId;
	readonly entries: readonly PaletteEntry<T>[];
	/** How many matched, which may be more than show. */
	readonly total: number;
};

type Indexed<T> = {
	readonly entry: PaletteEntry<T>;
	readonly title: string;
	readonly others: readonly string[];
};

/** The sources with their texts folded, ready to search. */
export type PaletteIndex<T> = readonly {
	readonly id: PaletteSourceId;
	readonly entries: readonly Indexed<T>[];
}[];

/** What the search field asks for. */
export type PaletteQuery = {
	/** Whether it starts with `>`, which keeps only the commands. */
	readonly commandsOnly: boolean;
	readonly words: readonly string[];
};

/** How many lines a group shows. Agents are what you look for most. */
const SHOWN: Record<PaletteSourceId, number> = {
	agent: 10,
	project: 6,
	note: 6,
	device: 6,
	command: 8,
	setting: 6,
};

/** Reads the search field. */
export const readQuery = (text: string): PaletteQuery => {
	const typed = text.trimStart();
	const commandsOnly = typed.startsWith(">");
	return { commandsOnly, words: searchWords(commandsOnly ? typed.slice(1) : typed) };
};

/** Folds the sources' texts. Texts many entries share, such as a setting's labels, fold once. */
export const indexPalette = <T>(sources: readonly PaletteSource<T>[]): PaletteIndex<T> => {
	const known = new Map<string, string>();
	const folded = (text: string): string => {
		let plain = known.get(text);
		if (plain === undefined) {
			plain = fold(text).folded;
			known.set(text, plain);
		}
		return plain;
	};
	return sources.map(({ id, entries }) => ({
		id,
		entries: entries.map((entry) => ({
			entry,
			title: folded(entry.title),
			others: [entry.detail, ...entry.terms].map(folded),
		})),
	}));
};

const LETTER = /[\p{L}\p{N}]/u;

type Place = "start" | "word" | "inside";

// The best place a text has the word, or null when it lacks it.
const placeIn = (text: string, word: string): Place | null => {
	let at = text.indexOf(word);
	if (at === -1) return null;
	if (at === 0) return "start";
	for (; at !== -1; at = text.indexOf(word, at + 1)) {
		if (!LETTER.test(text[at - 1]!)) return "word";
	}
	return "inside";
};

const IN_TITLE: Record<Place, number> = { start: 8, word: 6, inside: 4 };
const ELSEWHERE: Record<Place, number> = { start: 2, word: 2, inside: 1 };

// How well an entry matches, or null when a word is nowhere in it.
const scoreOf = <T>({ title, others }: Indexed<T>, words: readonly string[]): number | null => {
	let score = 0;
	for (const word of words) {
		const place = placeIn(title, word);
		if (place !== null) {
			score += IN_TITLE[place];
			continue;
		}
		let best = 0;
		for (const text of others) {
			const found = placeIn(text, word);
			if (found !== null) best = Math.max(best, ELSEWHERE[found]);
			if (best === ELSEWHERE.word) break;
		}
		if (best === 0) return null;
		score += best;
	}
	// The words as typed, in a row, beat the same words apart.
	const phrase = words.join(" ");
	if (title === phrase) score += 4;
	else if (title.startsWith(phrase)) score += 2;
	return score;
};

/**
 * What the words find, the group with the best match first and each
 * group's best first. Equal matches keep the order their source lists them
 * in. With no words, every entry matches, in the sources' order.
 */
export const searchPalette = <T>(
	index: PaletteIndex<T>,
	{ commandsOnly, words }: PaletteQuery
): PaletteGroup<T>[] => {
	const groups = index.flatMap(({ id, entries }) => {
		if (commandsOnly && id !== "command") return [];
		const seen = new Set<string>();
		const hits: { readonly entry: PaletteEntry<T>; readonly score: number }[] = [];
		for (const item of entries) {
			if (seen.has(item.entry.key)) continue;
			const score = scoreOf(item, words);
			if (score === null) continue;
			seen.add(item.entry.key);
			hits.push({ entry: item.entry, score });
		}
		if (hits.length === 0) return [];
		hits.sort((a, b) => b.score - a.score);
		const shown = commandsOnly ? hits : hits.slice(0, SHOWN[id]);
		return [{ id, entries: shown.map((hit) => hit.entry), total: hits.length, best: hits[0]! }];
	});
	return groups
		.sort((a, b) => b.best.score - a.best.score)
		.map(({ id, entries, total }) => ({ id, entries, total }));
};
