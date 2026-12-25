// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Tells a key you meant for a card or a dialog from a stray one. Whatever
// shows or takes the focus by itself leaves your keys alone for a moment, so
// a second Return never answers what you haven't read. What you went to
// yourself, with ⌘J, a click or Tab, takes them at once. A held key counts
// once, and nothing opens over you while you're typing.

import {
	type FocusEvent,
	type KeyboardEvent,
	type SyntheticEvent,
	useLayoutEffect,
	useRef,
	useState,
} from "react";

/** How long what shows or takes the focus by itself leaves your keys alone, in milliseconds. */
export const SETTLE_MS = 500;

// How long after a key in a field you still count as typing, and how often
// something that waits for you to stop looks again.
const TYPING_MS = 1_000;
const LOOK_MS = 100;

/** Whether `at` is less than `ms` ago. A clock set back since doesn't count. */
export const lately = (at: number, ms = SETTLE_MS): boolean => {
	const passed = Date.now() - at;
	return passed >= 0 && passed < ms;
};

const MODIFIERS = new Set(["Meta", "Control", "Alt", "Shift", "CapsLock"]);
// Keys that end what you type rather than add to it.
const ENDS = new Set(["Enter", "Escape", "Tab"]);

/** Whether a key went to something you type in, which keeps it. */
export const typesInto = (at: EventTarget | null): at is HTMLElement =>
	at instanceof HTMLElement &&
	(at.isContentEditable || at.matches("input, textarea, [contenteditable='true']"));

// When you last did anything, typed in a field, and went somewhere yourself.
let actedAt = -Infinity;
let typedAt = -Infinity;
let wentAt = -Infinity;

window.addEventListener(
	"keydown",
	(event) => {
		const { key, target, metaKey, ctrlKey, repeat } = event;
		if (MODIFIERS.has(key)) return;
		// Held down, a key presses a button once, and not the ones that follow it.
		if (repeat && target instanceof HTMLButtonElement && (key === "Enter" || key === " "))
			event.preventDefault();
		const text = typesInto(target) && !metaKey && !ctrlKey && !ENDS.has(key);
		if (repeat && !text) return;
		actedAt = Date.now();
		typedAt = text ? actedAt : -Infinity;
		wentAt = key === "Tab" ? actedAt : -Infinity;
	},
	true
);
window.addEventListener(
	"pointerdown",
	() => {
		actedAt = Date.now();
		typedAt = wentAt = -Infinity;
	},
	true
);
window.addEventListener(
	"paste",
	() => {
		actedAt = typedAt = Date.now();
	},
	true
);

/** Notes that you go somewhere yourself, so what takes the focus next takes your keys at once. */
export const goOnPurpose = (): void => {
	wentAt = Date.now();
};

/** Whether you pressed a key or clicked after `at`. */
export const actedSince = (at: number): boolean => actedAt > at;

/** `open`, once you aren't in the middle of typing something. */
export const useAfterTyping = (open: boolean): boolean => {
	const [ready, setReady] = useState(false);
	useLayoutEffect(() => {
		if (!open) return;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const look = () => {
			if (lately(typedAt, TYPING_MS)) timer = setTimeout(look, LOOK_MS);
			else setReady(true);
		};
		look();
		return () => {
			clearTimeout(timer);
			setReady(false);
		};
	}, [open]);
	return open && ready;
};

/** Whether what `shown` names has been there for a moment, such as a plan that came as you pressed Return. */
export const useSettled = (shown: unknown): (() => boolean) => {
	const since = useRef<number | null>(null);
	useLayoutEffect(() => {
		since.current = Date.now();
	}, [shown]);
	return () => since.current !== null && !lately(since.current);
};

/**
 * Whether an event came from inside the element that hears it. React also
 * hands up the ones of a dialog or menu that opened from there.
 */
export const isInside = ({ target, currentTarget }: SyntheticEvent): boolean =>
	target instanceof Node && currentTarget.contains(target);

// The keys that can press a button, send a form from a field or close a dialog.
const pressesButtons = ({ key, target }: KeyboardEvent): boolean => {
	if (key === "Enter") return !typesInto(target) || target.matches("input");
	return key === "Escape" || (key === " " && !typesInto(target));
};

/**
 * Handlers that keep stray keys from what's in a card or dialog, its fields
 * and buttons included. `answers` says which keys can answer it. `summoned`
 * is for what only ever opens because you asked, such as the palette: every
 * key in it is meant, however long it took to draw. `yours` says whether you
 * went to it, or used it, since it last took the focus.
 */
export const useMeantKeys = <E extends HTMLElement>(
	answers: (event: KeyboardEvent<E>) => boolean = pressesButtons,
	summoned = false
) => {
	const since = useRef(-Infinity);
	const yours = useRef(false);
	useLayoutEffect(() => {
		since.current = Date.now();
	}, []);
	return {
		yours: (): boolean => yours.current,
		guard: {
			onFocus: (event: FocusEvent<E>): void => {
				if (!isInside(event)) return;
				const from = event.relatedTarget;
				if (from instanceof Node && event.currentTarget.contains(from)) return;
				since.current = Date.now();
				yours.current = lately(wentAt);
			},
			onPointerDownCapture: (event: SyntheticEvent<E>): void => {
				if (!isInside(event)) return;
				// The focus this click brings along is yours too.
				goOnPurpose();
				yours.current = true;
			},
			onKeyDownCapture: (event: KeyboardEvent<E>): void => {
				const { key } = event;
				if (!isInside(event) || MODIFIERS.has(key) || event.nativeEvent.isComposing) return;
				if (!answers(event)) {
					if (key === "Tab" || event.target !== event.currentTarget) yours.current = true;
					return;
				}
				// Esc never says yes, so it only has to be a press of its own.
				const settled = summoned || yours.current || !lately(since.current);
				const early = key !== "Escape" && !settled;
				if (event.repeat || early) {
					event.preventDefault();
					event.stopPropagation();
				} else if (key !== "Escape") yours.current = true;
			},
		},
	};
};
