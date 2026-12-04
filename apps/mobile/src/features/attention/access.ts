// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The buttons of a card an agent's call opens when it needs access it
// doesn't have: a test device, or starting an agent. They come in the
// card's order, Allow once, Time limit, Always and Deny, each answering by
// its option ID; Time limit asks how long first. maxd takes Always from a
// phone only with "Let this phone do everything", so without it the card
// leaves Always off and says why, as a reach card does.

import { type AccessCard, accessCard, phoneOptions } from "@maxhq/shared/agent-access/access-card";
import type { AccessAsk } from "@maxhq/shared/bindings";

import { type AskButton, askTone } from "./reach";

export type AccessShown = {
	readonly card: AccessCard;
	readonly buttons: readonly AskButton[];
	/** Set when the card leaves Always off for want of the phone's switch. */
	readonly held: boolean;
};

/**
 * The card for `ask`, with the buttons this phone shows. `mayChangeAccess`
 * is whether the agent's device takes the phone's gated requests.
 */
export const accessShown = (ask: AccessAsk, mayChangeAccess: boolean): AccessShown => {
	const card = accessCard(ask);
	const buttons = phoneOptions(card.options, mayChangeAccess).map((option, index): AskButton => ({
		key: option.kind,
		label: option.label,
		description: option.description,
		tone: askTone(index, option.kind === "deny"),
		answer: option.answer,
	}));
	return {
		card,
		buttons,
		held: !mayChangeAccess && card.options.some((option) => option.lasting),
	};
};
