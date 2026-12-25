// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Answering a card by keyboard, the same on every card with a row of
// answers: with the card focused, 1 to 9 pick one and Enter sends it, as on
// a question. The answer picked shows it with the Enter mark, so you read
// what goes out before it does. A card that gives something lasting or wide
// starts with none picked, and there Enter alone answers nothing.

import { type KeyboardEvent, useState } from "react";

/** Whether a key went to something you type in, which keeps it. */
export const typesInto = (at: EventTarget): boolean =>
	at instanceof HTMLElement &&
	(at.isContentEditable || at.matches("input, textarea, [contenteditable='true']"));

/** What a button needs to show its key, and that it's the one Enter sends. */
export type OptionKey = {
	/** The digit that picks it, or null past the ninth. */
	readonly digit: number | null;
	readonly picked: boolean;
};

/** The keys of a card's `count` answers, in the order their buttons show. */
export const useOptionKeys = ({
	count,
	first = null,
	off,
	onSend,
}: {
	count: number;
	/** The answer Enter sends before you pick one, or null for none. */
	first?: number | null;
	/** Set while an answer can't go out. */
	off: boolean;
	onSend: (index: number) => void;
}) => {
	const [picked, setPicked] = useState(first);
	const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
		if (event.metaKey || event.ctrlKey || event.altKey || event.nativeEvent.isComposing) return;
		if (/^[1-9]$/.test(event.key) && !typesInto(event.target)) {
			const index = Number(event.key) - 1;
			if (index >= count) return;
			event.preventDefault();
			setPicked(index);
			// Off a button in the card, whose own Enter would send that one.
			event.currentTarget.focus();
			return;
		}
		// Enter on the card itself. A button with focus takes its own.
		if (event.key !== "Enter" || event.target !== event.currentTarget) return;
		if (picked === null || picked >= count) return;
		event.preventDefault();
		if (!off && !event.repeat) onSend(picked);
	};
	const keyOf = (index: number): OptionKey => ({
		digit: index < 9 ? index + 1 : null,
		picked: picked === index,
	});
	return { onKeyDown, keyOf };
};
