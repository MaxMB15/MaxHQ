// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The buttons of a card an agent's call opens when it reaches past its
// grant, in the order maxd put them: Allow once, Always and Deny about an
// agent you named, Deny first and nothing lasting about one you never did,
// and Time limit after Allow once when maxd takes one. The first leads in
// the main button's look, and a later Deny shows as a no. Allow once and
// Deny answer by their option IDs, as a notification's buttons do; Always
// answers the question with the label maxd sent; Time limit asks how long
// first, so it has no answer of its own here. maxd takes Always from a
// phone only with "Let this phone do everything", so without it the card
// leaves Always off and says why. A time limit ends on its own, so it
// stays.

import {
	ALLOW_ONCE,
	DENY,
	reachCard,
	type ReachCard,
	type ReachOption,
} from "@maxhq/shared/agent-access/reach-card";
import { consentAnswer } from "@maxhq/shared/agent-view/consent";
import type { AttentionAnswer, Question, ReachAsk } from "@maxhq/shared/bindings";
import { ALLOW_ONCE_ACTION, DENY_ACTION } from "@maxhq/shared/push/push";

import type { Tone } from "./buttons";

/** One button on a card that asks for access: a reach card or an access card. */
export type AskButton = {
	readonly key: string;
	readonly label: string;
	/** What it lets the agent do, which VoiceOver reads after it. */
	readonly description: string;
	readonly tone: Tone;
	/** The answer it sends, or null for Time limit, which opens the sheet first. */
	readonly answer: AttentionAnswer | null;
};

/** The tone of the button at `index`: the first leads, and a later no shows as one. */
export const askTone = (index: number, deny: boolean): Tone =>
	index === 0 ? "primary" : deny ? "danger" : "secondary";

export type ReachShown = {
	readonly card: ReachCard;
	readonly buttons: readonly AskButton[];
	/** Set when the card leaves Always off for want of the phone's switch. */
	readonly held: boolean;
};

const answerOf = (question: Question, option: ReachOption): AttentionAnswer | null => {
	if (option.answer === null) return null;
	if (option.answer === ALLOW_ONCE) return { type: "option", id: ALLOW_ONCE_ACTION };
	if (option.answer === DENY) return { type: "option", id: DENY_ACTION };
	return consentAnswer(question, option.answer, false);
};

/**
 * The card for a reach `question`, with the buttons this phone shows.
 * `lasting` is whether the agent's device takes the phone's gated
 * requests, which Always needs.
 */
export const reachShown = (question: Question, ask: ReachAsk, lasting: boolean): ReachShown => {
	const card = reachCard(
		ask,
		question.options.map((option) => option.label)
	);
	const buttons = card.options
		.filter((option) => lasting || !option.lasting)
		.map((option, index): AskButton => ({
			key: option.answer ?? option.kind,
			label: option.label,
			description: option.description,
			tone: askTone(index, option.kind === "deny"),
			answer: answerOf(question, option),
		}));
	return { card, buttons, held: !lasting && card.options.some((option) => option.lasting) };
};
