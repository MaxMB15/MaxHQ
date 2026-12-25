// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Keeps the keyboard's place. A button that goes as you press it, or a
// panel that closes with the focus in it, leaves the focus on the page
// itself, and the next Tab starts at the window's top left. These move it
// along to what took the button's place, and back.

import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef } from "react";

/** Whether focus is nowhere, on the page itself. */
export const focusNowhere = (): boolean => {
	const at = document.activeElement;
	return at === null || at === document.body;
};

/**
 * For a button that turns into a question in its place. `ask` goes on the
 * question's safe answer, which takes the focus as it shows, and `button`
 * on the button, which gets the focus back once the question goes.
 */
export const useAskFocus = <Button extends HTMLElement>(asking: boolean) => {
	const answer = useRef<HTMLElement>(null);
	const ask = useCallback((element: HTMLElement | null) => {
		answer.current = element;
	}, []);
	const button = useRef<Button>(null);
	const asked = useRef(false);
	useEffect(() => {
		if (asking) answer.current?.focus();
		else if (asked.current && focusNowhere()) button.current?.focus();
		asked.current = asking;
	}, [asking]);
	return { ask, button };
};

/**
 * Hands the focus on when a part of the window goes with the focus in it:
 * `to` takes it, or else the pane or dialog the part was in.
 */
export const useFocusHandOff = (part: RefObject<HTMLElement | null>, to?: () => void): void => {
	const latest = useRef(to);
	useLayoutEffect(() => {
		latest.current = to;
	});
	useLayoutEffect(() => {
		const element = part.current;
		if (!element) return;
		const around = element.parentElement?.closest<HTMLElement>(
			'.dv-content-container, [role="dialog"]'
		);
		return () => {
			// The part is still in the page here, and gone by the timer.
			if (!element.contains(document.activeElement)) return;
			const hand = latest.current;
			setTimeout(() => {
				if (!focusNowhere()) return;
				if (hand) hand();
				else around?.focus();
			}, 0);
		};
	}, [part]);
};
