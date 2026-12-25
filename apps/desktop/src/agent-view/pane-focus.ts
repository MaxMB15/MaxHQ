// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Where your keys go in a pane. Its composer isn't the only text box in it:
// a card that waits on you holds an answer field above it, drawn with the
// same editor, and there Enter answers the card. So nothing here ever picks
// an answer field. A pane that waits on you hands the keys to the card
// itself, whose main button says what Enter does. That card leaves them
// alone for a moment, unless you went to it yourself, as with ⌘J.

import type { DockviewGroupPanel } from "dockview-react";
import { type RefObject, useLayoutEffect, useRef } from "react";

import { waitingOn } from "@/app/open-agent";
import type { Services } from "@/app/services";
import { paneParams } from "@/layout/pane-id";
import { panesOf } from "@/layout/panes";
import { focusDispatcher } from "@/layout/parts";
import { useFocusHandOff } from "@/lib/focus";
import type { AgentId } from "@maxhq/shared/bindings";

import { showRequest, STARTED_ASKS, WAITING_CARD } from "./request";

/** The agent's pane, which carries its ID. */
export const paneOf = (agent: AgentId): HTMLElement | undefined =>
	[...document.querySelectorAll<HTMLElement>("[data-agent-pane]")].find(
		(pane) => pane.dataset.agentPane === agent
	);

// The last text box that isn't an answer field: the composer, which sits
// under the conversation, or what a note's pane is written in.
const typedIn = (pane: Element, box: string): HTMLElement | undefined =>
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

const paneAround = (part: Element): Element | null => part.closest("[data-agent-pane]");

/** The composer of the pane `part` is in, if it has one. */
export const composerBeside = (part: Element): HTMLElement | undefined => {
	const pane = paneAround(part);
	return pane ? typedIn(pane, ".composer-editor") : undefined;
};

// The cards of a pane's own agent that wait on you, first to last. The ones
// of agents it started never get your keys from here: you go to those yourself.
const cardsIn = (pane: Element): HTMLElement[] =>
	[...pane.querySelectorAll<HTMLElement>(`[${WAITING_CARD}]`)].filter(
		(card) => !card.closest(`[${STARTED_ASKS}]`)
	);

// A card that waits on you outside the conversation, over the composer or in
// it. The ones in the conversation are the list's, which scrolls to them.
const cardOver = (pane: Element): HTMLElement | undefined =>
	cardsIn(pane).find((card) => !card.closest("[data-quote-item]"));

/**
 * Hands your keys on as a card you were on goes, such as when you answered
 * it: to the next card in its pane, or else to the composer. From one in the
 * dispatcher's panel they go to its box.
 */
export const useCardHandOff = (card: RefObject<HTMLElement | null>): void => {
	const around = useRef<{ pane: Element | null; row: Element | null }>(null);
	useLayoutEffect(() => {
		const at = card.current;
		around.current = at && { pane: paneAround(at), row: at.closest("[data-quote-item]") };
	}, [card]);
	useFocusHandOff(card, () => {
		if (!around.current?.pane) return focusDispatcher();
		const { pane, row } = around.current;
		// Its row goes too when you scrolled away from it, which answers nothing.
		const next = row?.isConnected === false ? undefined : cardsIn(pane)[0];
		(next ?? typedIn(pane, ".composer-editor"))?.focus();
	});
};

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
		if (agent === undefined) return;
		const waits = waitingOn(services, agent);
		if (waits !== null) showRequest(agent, waits);
	}, 0);
};
