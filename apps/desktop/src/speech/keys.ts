// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The key that dictates. It talks into the box you're in, or else the one
// at the foot of the pane you're in. Like the button, a short press starts
// and stops and a long one records while you hold it. Escape cancels, from
// anywhere, and does nothing else then.

import type { DictationTarget } from "@maxhq/shared/speech/dictation";

import type { Services } from "@/app/services";
import { matches, SHORTCUTS } from "@/layout/shortcuts";
import { panesOf } from "@/layout/panes";

import { speechOf } from "./store";

const BOX = "data-dictates";

/** Marks the element around a box and its microphone, for the key to find. */
export const DICTATES = { [BOX]: "" } as const;

const targets = new WeakMap<Element, DictationTarget>();

/** Says that the box around `button` dictates into `target`, until the call it returns. */
export const keepBox = (button: Element, target: DictationTarget): (() => void) => {
	const box = button.closest(`[${BOX}]`);
	if (!box) return () => undefined;
	targets.set(box, target);
	return () => {
		if (targets.get(box) === target) targets.delete(box);
	};
};

/** The box the key talks into, or null where there's none. */
const boxHere = (services: Services): DictationTarget | null => {
	const at = document.activeElement;
	const around = at?.closest(`[${BOX}]`);
	if (around) return targets.get(around) ?? null;
	// A dialog keeps the key to its own boxes.
	const place =
		at?.closest('[role="dialog"], [role="alertdialog"]') ??
		panesOf(services).api()?.activeGroup?.element;
	const boxes = [...(place?.querySelectorAll(`[${BOX}]`) ?? [])].filter((box) =>
		targets.has(box)
	);
	const last = boxes.at(-1);
	return last ? (targets.get(last) ?? null) : null;
};

/** Listens for the key across the window, and returns a call that stops. */
export const watchDictationKey = (services: Services): (() => void) => {
	const { dictation, window: speech } = speechOf(services);
	/** The key that started or ended a recording, while it's down. */
	let down: string | null = null;

	const take = (event: KeyboardEvent) => {
		event.preventDefault();
		event.stopImmediatePropagation();
	};
	const onDown = (event: KeyboardEvent) => {
		if (event.isComposing) return;
		const { recording, target } = dictation.view.getState();
		if (event.key === "Escape" && recording.at !== "idle") {
			take(event);
			dictation.cancel();
			return;
		}
		if (!matches(event, SHORTCUTS.dictate)) return;
		const { supported, prefs } = speech.getState().state;
		if (!supported || !prefs.on) return;
		const box = target ?? boxHere(services);
		if (!box) return;
		take(event);
		if (event.repeat) return;
		down = event.code;
		speech.setState({ refused: false });
		dictation.press(box);
	};
	const onUp = (event: KeyboardEvent) => {
		// macOS doesn't tell of a key let go while Command is down, so letting
		// go of any key it's held with counts too.
		if (down === null) return;
		if (event.code !== down && !["Meta", "Control", "Alt", "Shift"].includes(event.key)) return;
		down = null;
		dictation.release();
	};
	// Nobody tells the window about a key let go in another app.
	const onBlur = () => {
		if (down === null) return;
		down = null;
		dictation.release();
	};
	// Before the boxes and dialogs, which have uses of their own for Escape.
	window.addEventListener("keydown", onDown, true);
	window.addEventListener("keyup", onUp, true);
	window.addEventListener("blur", onBlur);
	return () => {
		window.removeEventListener("keydown", onDown, true);
		window.removeEventListener("keyup", onUp, true);
		window.removeEventListener("blur", onBlur);
	};
};
