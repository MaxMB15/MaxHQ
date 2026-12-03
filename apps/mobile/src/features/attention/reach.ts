// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The buttons of a card an agent's call opens when it reaches past its
// grant, in the order maxd put them: Allow once, Always and Deny about an
// agent you named, Deny first and nothing lasting about one you never did.
// The first leads in the main button's look, and a later Deny shows as a
// no. Allow once and Deny answer by their option IDs, as a notification's
// buttons do; Always answers the question with the label maxd sent. maxd
// takes Always from a phone only with "Let this phone do everything", so
// without it the card leaves Always off and says why.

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

/** One button on a reach card, with what it sends. */
export type ReachButton = {
	readonly key: string;
	readonly label: string;
	/** What it does, read after the label. */
	readonly description: string;
	readonly tone: Tone;
	readonly answer: AttentionAnswer;
};

/** A reach card as the phone draws it. */
export type ReachShown = {
	readonly card: ReachCard;
	readonly buttons: readonly ReachButton[];
	/** Set when maxd offered Always and the phone can't pick it. */
	readonly held: boolean;
};

const answerOf = (question: Question, option: ReachOption): AttentionAnswer => {
	if (option.answer === ALLOW_ONCE) return { type: "option", id: ALLOW_ONCE_ACTION };
	if (option.answer === DENY) return { type: "option", id: DENY_ACTION };
	return consentAnswer(question, option.answer, false);
};

/**
 * The reach card `question` asks about `ask`. `lasting` says whether the
 * device takes this phone's gated requests, which Always needs.
 */
export const reachShown = (question: Question, ask: ReachAsk, lasting: boolean): ReachShown => {
	const card = reachCard(
		ask,
		question.options.map((option) => option.label)
	);
	const buttons = card.options
		.filter((option) => lasting || !option.lasting)
		.map((option, index): ReachButton => ({
			key: option.answer,
			label: option.label,
			description: option.description,
			tone: index === 0 ? "primary" : option.answer === DENY ? "danger" : "secondary",
			answer: answerOf(question, option),
		}));
	return { card, buttons, held: !lasting && card.options.some((option) => option.lasting) };
};
