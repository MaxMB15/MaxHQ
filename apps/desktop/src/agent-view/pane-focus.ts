// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Where your keys go in a pane. Its composer isn't the only text box in it:
// a card that waits on you holds an answer field above it, drawn with the
// same editor, and there Enter answers the card. So nothing here ever picks
// an answer field. A pane that waits on you hands the keys to the card
// itself, whose main button says what Enter does.

import type { DockviewGroupPanel } from "dockview-react";

import { goToWaiting } from "@/app/open-agent";
import type { Services } from "@/app/services";
import { paneParams } from "@/layout/pane-id";
import { panesOf } from "@/layout/panes";
import type { AgentId } from "@maxhq/shared/bindings";

import { WAITING_CARD } from "./request";

/** The agent's pane, which carries its ID. */
export const paneOf = (agent: AgentId): HTMLElement | undefined =>
	[...document.querySelectorAll<HTMLElement>("[data-agent-pane]")].find(
		(pane) => pane.dataset.agentPane === agent
	);

// The last text box that isn't an answer field: the composer, which sits
// under the conversation, or what a note's pane is written in.
const typedIn = (pane: HTMLElement, box: string): HTMLElement | undefined =>
	[...pane.querySelectorAll<HTMLElement>(box)]
		.filter((found) => !found.closest(".answer-field"))
		.at(-1);

/** The text box of the agent's composer, while its pane shows. */
export const composerOf = (agent: AgentId): HTMLElement | undefined => {
	const pane = paneOf(agent);
	return pane && typedIn(pane, ".composer-editor");
};

/** Puts focus in the agent's composer. */
export const focusComposer = (agent: AgentId): void => composerOf(agent)?.focus();

// A card that waits on you outside the conversation, over the composer or in
// it. The ones in the conversation are the list's, which scrolls to them.
const cardOver = (pane: HTMLElement): HTMLElement | undefined =>
	[...pane.querySelectorAll<HTMLElement>(`[${WAITING_CARD}]`)].find(
		(card) => !card.closest("[data-quote-item]")
	);

// The terminal of a terminal's own pane. A command's card in another pane
// draws one too, and what you type there would go to the command.
const terminalIn = ({ element, activePanel }: DockviewGroupPanel): HTMLElement | null =>
	activePanel && paneParams(activePanel.id).kind === "terminal"
		? element.querySelector<HTMLElement>(".xterm-helper-textarea")
		: null;

/**
 * Hands your keys to the active pane once it has drawn, after a shortcut or
 * a command moved to it: to the card that waits on you, or else to the
 * composer, note or terminal you type in there. A pane with none of them
 * takes the focus itself, so what you type never goes to the pane you left.
 */
export const focusActivePane = (services: Services): void => {
	setTimeout(() => {
		const group = panesOf(services).api()?.activeGroup;
		if (!group) return;
		const pane = group.element;
		const card = cardOver(pane);
		if (card) return card.focus();
		const agent = pane.querySelector<HTMLElement>("[data-agent-pane]")?.dataset.agentPane;
		const into =
			typedIn(pane, ".composer-editor") ??
			typedIn(pane, '[contenteditable="true"]') ??
			terminalIn(group) ??
			pane.querySelector<HTMLElement>(".dv-content-container");
		into?.focus();
		if (agent !== undefined) goToWaiting(services, agent);
	}, 0);
};
