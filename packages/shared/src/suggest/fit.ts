// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// How a suggestion follows your typing: it shows what's left of it while
// the words you typed are its own, and you can take it whole or a word at a
// time.

/** A suggested reply: the words you had typed when it was made, and what comes after them. */
export type Suggestion = {
	readonly typed: string;
	readonly text: string;
};

/**
 * What's left of a suggestion after `typed`, or null when you typed
 * something else or all of it. Capitals don't matter, so `Yes` still takes
 * the rest of `yes, push it`.
 */
export const restOf = ({ typed: before, text }: Suggestion, typed: string): string | null => {
	const whole = before + text;
	if (typed.length >= whole.length) return null;
	if (whole.slice(0, typed.length).toLowerCase() !== typed.toLowerCase()) return null;
	const rest = whole.slice(typed.length);
	return rest.trim() === "" ? null : rest;
};

/** The next word of what's left, with the space before it. */
export const nextWord = (rest: string): string => /^\s*\S+/u.exec(rest)?.[0] ?? rest;
