// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// F6 goes round the window's parts, the header, the sidebar, the main area
// and a tour's card while one runs, and Shift and F6 goes back, as in other
// apps. Tab alone takes some fifty stops from the window's top to the
// conversation.

import { focusActivePane } from "@/agent-view/pane-focus";
import type { Services } from "@/app/services";
import { TOUR_CARD } from "@/tour/mark";

/** Puts focus in the box that asks the dispatcher. */
export const focusDispatcher = (): void =>
	document.querySelector<HTMLElement>("header .composer-editor")?.focus();

const FIRST = 'button:not(:disabled):not([tabindex="-1"]), input, [tabindex="0"]';

// The row the sidebar keeps for the keyboard, or the first thing in a part.
const enter = (part: Element): void =>
	(
		part.querySelector<HTMLElement>('[data-agent-row][tabindex="0"]') ??
		part.querySelector<HTMLElement>(FIRST)
	)?.focus();

/** Moves focus to the next part of the window, or the one before. */
export const goToPart = (services: Services, step: 1 | -1): void => {
	const parts = ["body header", "nav[id]", "main", `[${TOUR_CARD}]`].flatMap((where) => {
		const part = document.querySelector<HTMLElement>(where);
		return part && part.getClientRects().length > 0 ? [part] : [];
	});
	const at = parts.findIndex((part) => part.contains(document.activeElement));
	// From nowhere it goes to the main area, forward or back.
	const to =
		at < 0
			? parts.find((part) => part.matches("main"))
			: parts[(at + step + parts.length) % parts.length];
	if (!to) return;
	if (to.matches(`[${TOUR_CARD}]`)) return to.focus();
	const { mode, pullsOf } = services.ui.getState();
	if (to.matches("main") && mode === "projects" && pullsOf === null) focusActivePane(services);
	else enter(to);
};
