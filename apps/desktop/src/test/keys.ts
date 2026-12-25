// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { act, fireEvent } from "@testing-library/react";
import { vi } from "vitest";

import { goOnPurpose, SETTLE_MS } from "@/lib/meant-keys";

/**
 * Presses a key where the focus is and does what a browser then does, which
 * jsdom leaves out: Return and Space press a button, and Return in a field
 * sends its form.
 */
export const press = (key: string, init: KeyboardEventInit = {}): void =>
	act(() => {
		const at = document.activeElement ?? document.body;
		if (!fireEvent.keyDown(at, { key, ...init })) return;
		if (at instanceof HTMLButtonElement) {
			if (key === "Enter" || key === " ") at.click();
		} else if (key === "Enter" && at instanceof HTMLInputElement && at.form) {
			const sends = at.form.querySelector<HTMLButtonElement>('[type="submit"]');
			if (!sends) at.form.requestSubmit();
			else sends.click();
		}
	});

/** Gives an element the focus, as the app does by itself. */
export const focusOn = (element: HTMLElement): void => act(() => element.focus());

/** Goes to a card as ⌘J does, so its keys answer at once. */
export const goTo = (card: HTMLElement): void => {
	goOnPurpose();
	focusOn(card);
};

let now = 0;

/**
 * Stops the clock, so a slow machine never makes a quick key a late one.
 * Returns the call that moves it on, by as long as a card takes to settle.
 */
export const stopClock = (): ((ms?: number) => void) => {
	// Past every key of the test before.
	now = Math.max(now, Date.now()) + 60_000;
	vi.spyOn(Date, "now").mockImplementation(() => now);
	return (ms = SETTLE_MS) => {
		now += ms;
	};
};
