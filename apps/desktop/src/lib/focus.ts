// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Keeps the keyboard's place. A button that goes as you press it, or a
// panel that closes with the focus in it, leaves the focus on the page
// itself, and the next Tab starts at the window's top left. These move it
// along to what took the button's place, and back.

import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef } from "react";

/** What lies over the page: a dialog or a menu. */
export const OVER = '[role="dialog"], [role="alertdialog"], [role="menu"]';

/** Whether focus is nowhere, on the page itself. */
export const focusNowhere = (): boolean => {
	const at = document.activeElement;
	return at === null || at === document.body;
};

/**
 * For a button that turns into a question in its place. `ask` goes on the
 * question's safe answer, which takes the focus as it shows, and `button`
 * on the button, which gets the focus back once the question goes. A
 * question that scrolls to its own start sets `preventScroll`: WebKit
 * scrolls to what has the focus a moment later, and past that start.
 */
export const useAskFocus = <Button extends HTMLElement>(
	asking: boolean,
	{ preventScroll }: FocusOptions = {}
) => {
	const answer = useRef<HTMLElement>(null);
	const ask = useCallback((element: HTMLElement | null) => {
		answer.current = element;
	}, []);
	const button = useRef<Button>(null);
	const asked = useRef(false);
	useEffect(() => {
		if (asking) answer.current?.focus({ preventScroll });
		else if (asked.current && focusNowhere()) button.current?.focus();
		asked.current = asking;
	}, [asking, preventScroll]);
	return { ask, button };
};

/**
 * Hands the focus on when a part of the window goes with the focus in it, or
 * in a dialog or menu over it, or lost to a button in it that turned off:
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
		let last = false;
		const follow = ({ type, relatedTarget: to }: FocusEvent) => {
			if (type === "focusin") last = true;
			// Going nowhere, or to what lies over the page, isn't going elsewhere.
			else if (to instanceof Element && !to.closest(OVER)) last = element.contains(to);
		};
		element.addEventListener("focusin", follow);
		element.addEventListener("focusout", follow);
		return () => {
			element.removeEventListener("focusin", follow);
			element.removeEventListener("focusout", follow);
			// The part is still in the page here, and gone by the timer.
			if (!last && !element.contains(document.activeElement)) return;
			const hand = latest.current;
			setTimeout(() => {
				if (!focusNowhere()) return;
				if (hand) hand();
				else around?.focus();
			}, 0);
		};
	}, [part]);
};

/**
 * Puts the focus in the row after `row`, or the one before it at the end, as
 * `row` is about to go, so a few can go one after another. `find` picks what
 * takes it there, and `otherwise` does when no row is left.
 */
export const focusNextRow = (
	row: Element | null,
	find = "button",
	otherwise: HTMLElement | null = null
): void => {
	const near = row?.nextElementSibling ?? row?.previousElementSibling;
	const to = near?.matches(find) ? near : near?.querySelector(find);
	(to instanceof HTMLElement ? to : otherwise)?.focus();
};
