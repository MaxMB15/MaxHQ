// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The app's own sheet and confirm card, the same on iOS and Android
// (ChooseSheet draws both). `choose` shows a short list of choices, and
// `showSheet` a richer page with tiles, groups, values and pages that open
// in place. `confirm` asks before something that can't be undone, and
// `answer` asks between two answers. The close button, a tap outside, a
// swipe down and Android's back close either as Cancel would.

import {
	type Answer,
	ask,
	askCard,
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
};

/** Asks `question` with a red `action` and Cancel; a tap on `action` runs `run`. */
export const confirm = (question: Question, action: string, run: () => void): void =>
	askCard({
		icon: question.icon ?? "alert",
		title: question.title,
		detail: question.detail,
		action,
		answered: (pressed) => {
			if (pressed === "action") run();
		},
	});

/**
 * Asks `question` with its `other` answer and a red `action`, and gives
 * which you tapped, or null when the card was closed another way.
 */
export const answer = (
	question: Question & { readonly action: string; readonly other: string }
): Promise<Answer> =>
	new Promise((resolve) =>
		askCard({
			icon: question.icon ?? "alert",
			title: question.title,
			detail: question.detail,
			action: question.action,
			other: question.other,
			answered: resolve,
		})
	);
