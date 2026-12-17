// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The buttons of the card of a move an agent asks for, in maxd's order.
// maxd takes Always allow, a mode that acts without asking and, for an agent
// another device asks for, Approve in such a mode, from a phone only with "Let this phone do everything", so without it the card
// leaves them off and says why, as an access card does.

import { type MoveCard, moveCard } from "@maxhq/shared/agent-access/move-card";
import type { MoveAsk, Question } from "@maxhq/shared/bindings";

import { type AskButton, askTone } from "./reach";

export type MoveShown = {
	readonly card: MoveCard;
	readonly buttons: readonly AskButton[];
	/** Set when the card leaves an answer off for want of the phone's switch. */
	readonly held: boolean;
};

/**
 * The card for `ask`, with the buttons this phone shows. `mayChangeAccess`
 * is whether the agent's device takes the phone's gated requests.
 */
export const moveShown = (
	ask: MoveAsk,
	question: Question,
	mayChangeAccess: boolean
): MoveShown => {
	const card = moveCard(ask, question);
	const offered = card.options.filter((option) => mayChangeAccess || !option.gated);
	return {
		card,
		buttons: offered.map((option, index): AskButton => ({
			key: option.kind,
			label: option.label,
			description: option.description,
			tone: askTone(index, option.kind === "decline"),
			answer: option.answer,
		})),
		held: offered.length < card.options.length,
	};
};
