// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The app's own sheet and confirm card, the same on iOS and Android
// (ChooseSheet draws both). `choose` shows a short list of choices, and
// `showSheet` a richer page with tiles, groups, values and pages that open
// in place. `confirm` and `agrees` ask before something that can't be undone,
// and `answer` asks between two answers. The close button, a tap outside, a
// swipe down and Android's back close either as Cancel would.

import {
	type Answer,
	ask,
	askCard,
	type CardBox,
	type CardLines,
	type Choice,
	type SheetIcon,
	type SheetPage,
	type SheetSection,
	showSheet,
} from "./choose-sheet";

export type { Answer, Choice, SheetIcon, SheetPage, SheetSection };
export { showSheet };

/** Shows `choices` under `title` and `message`; a pick runs its `pick`, Cancel nothing. */
export const choose = (title: string, choices: readonly Choice[], message?: string): void =>
	ask(title, choices, message);

/** What a confirm card asks, and the icon over it (a warning sign unless set). */
export type Question = {
	readonly title: string;
	readonly detail: string;
	readonly icon?: SheetIcon;
	/** Lines it's about, such as a repository's own git settings. */
	readonly lines?: CardLines;
	/** A box to tick. */
	readonly box?: CardBox;
};

// The question as the card takes it, apart from its buttons.
const cardOf = ({ icon = "alert", title, detail, lines, box }: Question) => ({
	icon,
	title,
	detail,
	lines,
	box,
});

/**
 * Asks `question` with a red `action` and Cancel; a tap on `action` runs
 * `run`, with whether the question's box was ticked.
 */
export const confirm = (question: Question, action: string, run: (ticked: boolean) => void): void =>
	askCard({
		...cardOf(question),
		action,
		answered: (pressed, ticked) => {
			if (pressed === "action") run(ticked);
		},
	});

/** Asks `question` with its red `action` and Cancel, and gives whether you said yes. */
export const agrees = (question: Question & { readonly action: string }): Promise<boolean> =>
	new Promise((resolve) =>
		askCard({
			...cardOf(question),
			action: question.action,
			answered: (pressed) => resolve(pressed === "action"),
		})
	);

/**
 * Asks `question` with its `other` answer and a red `action`, and gives
 * which you tapped, or null when the card was closed another way.
 */
export const answer = (
	question: Question & { readonly action: string; readonly other: string }
): Promise<Answer> =>
	new Promise((resolve) =>
		askCard({
			...cardOf(question),
			action: question.action,
			other: question.other,
			answered: (pressed) => resolve(pressed),
		})
	);
