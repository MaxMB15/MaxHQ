// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Dictating in a plain text box, such as a commit message. The box can't
// draw words that aren't in its text, so they show along its foot, and only
// the final text goes in, at the caret.

import type { DictationTarget } from "@maxhq/shared/speech/dictation";

type Box = HTMLTextAreaElement | HTMLInputElement;

/** The text box as a box to dictate in. */
export const textBoxTarget = (
	box: () => Box | null,
	{ names, send }: Pick<DictationTarget, "names" | "send">
): DictationTarget => ({
	around: () => {
		const now = box();
		if (!now) return ["", ""];
		const { value } = now;
		return [
			value.slice(0, now.selectionStart ?? value.length),
			value.slice(now.selectionEnd ?? value.length),
		];
	},
	names,
	land: (text, focus) => {
		const now = box();
		if (!now) return;
		// Typing it is the only way that lands on the box's own undo list, and
		// it needs the focus. It's an old call that every webview has, and it
		// tells React too.
		if (focus) {
			now.focus();
			if (now.ownerDocument.execCommand?.("insertText", false, text)) return;
		}
		now.setRangeText(
			text,
			now.selectionStart ?? now.value.length,
			now.selectionEnd ?? now.value.length,
			"end"
		);
		now.dispatchEvent(new Event("input", { bubbles: true }));
	},
	...(send && { send }),
});
