// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The words of the setting for the cards at the ends of a conversation:
// whether they float over it or each end has a strip of its own.

/** The setting's label, as its key. */
export const CARDS_LABEL = "Cards over the conversation";

/** Which cards these are and what the choices do, under the setting, as its key. */
export const CARDS_NOTE =
	"Port prompts, a process that uses too much memory, a stopped agent and the like. When they float, the text scrolls behind them. A strip of their own takes room from the conversation.";

/** The choices' names, as their keys. */
export const CARDS_FLOATING = "Floating over the text";
export const CARDS_IN_STRIPS = "In their own strip";
