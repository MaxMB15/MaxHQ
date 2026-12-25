// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What the app's sheet shows: a stack of pages of choices, or a card that
// asks before something that can't be undone. `choose`, `showSheet`,
// `confirm` and `answer` ask here, and ChooseSheet, mounted once in the
// app, draws it. This file stays free of React Native so its rules can be
// tested on their own.
//
// A pick closes the sheet first and runs only once the sheet is gone:
// ChooseSheet calls `closed` when its slide out ends. A pick that opens a
// dialog, a screen or another sheet then opens it over the app rather than
// under or into a sheet that is still on its way out. A choice with a
// `page` opens that page in place instead, with a back button; Back pops
// it and the close button closes the whole stack.

import type { ActivityLook } from "@maxhq/shared/status/activity";

import { createStore } from "zustand/vanilla";

/** The icons a sheet can draw. ChooseSheet turns each into its line icon. */
export type SheetIcon =
	| "access"
	| "alert"
	| "changes"
	| "copy"
	| "delete"
	| "details"
	| "edit"
	| "effort"
	| "export"
	| "find"
	| "fork"
	| "link"
	| "model"
	| "move"
	| "permission"
	| "prompts"
	| "rename"
	| "run"
	| "running"
	| "share"
	| "stop"
	| "subAgents"
	| "usage";

/** How a choice looks, apart from what it does. */
type ChoiceLook = {
	readonly label: string;
	/** Red, for one that throws something away. */
	readonly destructive?: boolean;
	/** Grayed out, such as the one already picked or one this phone may not pick. */
	readonly disabled?: boolean;
	/** A line icon before the label. */
	readonly icon?: SheetIcon;
	/** A second line under the label, such as what a mode does. */
	readonly detail?: string;
	/** What it's set to now, on the right, such as "Ask first". */
	readonly value?: string;
	/** A count in a pill on the right, such as the sub-agents running. */
	readonly count?: number;
	/**
	 * Set on each choice of a pick-one list: a radio before the label, filled
	 * on the current one.
	 */
	readonly checked?: boolean;
	/**
	 * A chip after the label: why a grayed one can't be picked ("Needs the
	 * switch"), or a mark such as "Default".
	 */
	readonly note?: string;
};

/**
 * One choice. It either runs `pick` after the sheet has closed, or opens
 * `page` in place, with a chevron to say so.
 */
export type Choice = ChoiceLook &
	(
		| { readonly pick: () => void; readonly page?: undefined }
		| { readonly page: () => SheetPage; readonly pick?: undefined }
	);

/** A group of choices on one rounded card, with an optional label over it. */
export type SheetSection = { readonly title?: string; readonly choices: readonly Choice[] };

/** One page of the sheet. */
export type SheetPage = {
	readonly title: string;
	/** A line under the title. */
	readonly subtitle?: string;
	/** The dot before the subtitle, as an agent's header has. */
	readonly status?: ActivityLook;
	/** Square buttons over the groups, for the everyday choices. */
	readonly tiles?: readonly Choice[];
	readonly sections: readonly SheetSection[];
	/** A line under the groups, such as why some are grayed. */
	readonly footer?: string;
};

/** What a confirm card's buttons answer; null when it was closed another way. */
export type Answer = "action" | "other" | null;

/** Lines a card is about, each shown in full, with a line under them. */
export type CardLines = {
	readonly label: string;
	readonly items: readonly string[];
	readonly note: string;
};

/** A box on a card to tick, off until you do, and what ticking it means. */
export type CardBox = { readonly label: string; readonly detail: string };

/** A card from the bottom that asks before something. */
export type ConfirmCard = {
	readonly icon: SheetIcon;
	readonly title: string;
	readonly detail: string;
	/** The red button's label. */
	readonly action: string;
	/** The second answer's label, or undefined for Cancel, which answers null. */
	readonly other?: string;
	readonly lines?: CardLines;
	readonly box?: CardBox;
	/** Runs once the card has closed, with what was tapped and whether the box was ticked. */
	readonly answered: (pressed: Answer, ticked: boolean) => void;
};

export type Showing =
	| { readonly kind: "sheet"; readonly id: number; readonly pages: readonly SheetPage[] }
	| {
			readonly kind: "confirm";
			readonly id: number;
			readonly card: ConfirmCard;
			/** Whether the card's box is ticked. */
			readonly ticked: boolean;
	  };

type SheetState = {
	/** The sheet or card on screen, or null. It stays while it slides out. */
	readonly showing: Showing | null;
	/** False once it's on its way out. */
	readonly open: boolean;
	/** What runs once it's gone: the pick, or the card's answer. */
	readonly after: (() => void) | null;
};

export const sheetState = createStore<SheetState>(() => ({
	showing: null,
	open: false,
	after: null,
}));

let shown = 0;

let front: () => string | undefined = () => undefined;

/** The screen that was in front as the sheet or card came up. */
let over: string | undefined;

/** Says how to tell which screen is in front, by its key. */
export const tellFront = (tell: () => string | undefined): void => {
	front = tell;
};

/**
 * Closes a sheet or card whose screen isn't in front any more, as when a
 * notification opened another agent. What it offers is about the screen it
 * came up over, so its Delete could be read as the new one's. One asked
 * since the screen changed stays.
 */
export const screenChanged = (): void => {
	if (over !== front()) dismiss();
};

/**
 * Runs what waited for the sheet to go, now that it has. A sheet still open
 * stays: only one on its way out can have finished going.
 */
export const closed = (): void => {
	const { open, after } = sheetState.getState();
	if (open) return;
	sheetState.setState({ showing: null, open: false, after: null });
	after?.();
};

const show = (showing: Showing): void => {
	// One asked while another shows takes its place. One still open closes
	// as a tap outside would, so a card answers null; what one on its way out
	// waits to run runs first, so nothing picked is lost.
	const old = sheetState.getState();
	if (old.showing) {
		if (old.open) dismiss();
		closed();
	}
	over = front();
	sheetState.setState({ showing, open: true, after: null });
};

/**
 * Shows `page`, in place of any sheet or card showing. The call it gives
 * back puts a newer first page in its place, such as one with a count that
 * has come in, and does nothing once the sheet is on its way out. The page
 * keeps the same choices, so nothing moves under a finger.
 */
export const showSheet = (page: SheetPage): ((newer: SheetPage) => void) => {
	shown += 1;
	const id = shown;
	show({ kind: "sheet", id, pages: [page] });
	return (newer) => {
		const { showing, open } = sheetState.getState();
		if (!open || showing?.kind !== "sheet" || showing.id !== id) return;
		sheetState.setState({
			showing: { ...showing, pages: [newer, ...showing.pages.slice(1)] },
		});
	};
};

/** Shows `choices` under `title` and `message`, as a page with one group. */
export const ask = (title: string, choices: readonly Choice[], message?: string): void => {
	showSheet({ title, subtitle: message, sections: [{ choices }] });
};

/** Shows `card`, in place of any sheet or card showing. */
export const askCard = (card: ConfirmCard): void => {
	shown += 1;
	show({ kind: "confirm", id: shown, card, ticked: false });
};

/** The page on top of the sheet, or null. */
export const topPage = (state: Pick<SheetState, "showing">): SheetPage | null =>
	state.showing?.kind === "sheet" ? (state.showing.pages.at(-1) ?? null) : null;

/** Starts the sheet or card on its way out; `after` runs once it's gone. */
const leave = (after: (() => void) | null): void => {
	const { showing, open } = sheetState.getState();
	if (!showing || !open) return;
	sheetState.setState({ open: false, after });
};

/**
 * Closes the sheet without a pick, as the close button, a tap outside or a
 * swipe down does. A card answers null.
 */
export const dismiss = (): void => {
	const { showing } = sheetState.getState();
	leave(showing?.kind === "confirm" ? () => showing.card.answered(null, showing.ticked) : null);
};

/** Goes back a page, or closes the sheet from its first page, as Android's back does. */
export const back = (): void => {
	const { showing, open } = sheetState.getState();
	if (!open) return;
	if (showing?.kind === "sheet" && showing.pages.length > 1) {
		sheetState.setState({ showing: { ...showing, pages: showing.pages.slice(0, -1) } });
		return;
	}
	dismiss();
};

/**
 * Picks `choice` on the page on top: opens its page in place, or closes the
 * sheet and runs it once the sheet is gone. A grayed one does nothing.
 */
export const pick = (choice: Choice): void => {
	const { showing, open } = sheetState.getState();
	if (!open || showing?.kind !== "sheet" || choice.disabled) return;
	if (choice.page) {
		sheetState.setState({ showing: { ...showing, pages: [...showing.pages, choice.page()] } });
		return;
	}
	leave(choice.pick);
};

/** Picks the choice at `index` of the top page's groups, counted across them in order. */
export const pickAt = (index: number): void => {
	const page = topPage(sheetState.getState());
	const choice = page?.sections.flatMap((section) => section.choices)[index];
	if (choice) pick(choice);
};

/** Ticks the box of the card showing, or unticks it. */
export const tick = (): void => {
	const { showing, open } = sheetState.getState();
	if (!open || showing?.kind !== "confirm") return;
	sheetState.setState({ showing: { ...showing, ticked: !showing.ticked } });
};

/** Answers the card showing: its red action, or its other answer. */
export const press = (pressed: "action" | "other"): void => {
	const { showing } = sheetState.getState();
	if (showing?.kind !== "confirm") return;
	leave(() =>
		showing.card.answered(
			showing.card.other === undefined && pressed === "other" ? null : pressed,
			showing.ticked
		)
	);
};
