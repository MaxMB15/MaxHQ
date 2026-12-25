// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The controls a tour lights up, on the page, and the fields its card stays
// off. Each carries its mark in
// `data-tour`, put there with `tourMark`, and these find it: whether it's
// on screen, and the part of it you can press now, which leaves out what a
// scrolled list cuts off and what a dialog covers.

import { type Edges, insideOf, overlap } from "@/lib/place-beside";
import { SIDEBAR_ID } from "@/sidebar/toggle";
import type { TourMark } from "@maxhq/shared/tour/marks";

/** Puts a mark on a control, as `<button {...tourMark("commit")}>`. */
export const tourMark = (mark: TourMark): { readonly "data-tour": TourMark } => ({
	"data-tour": mark,
});

/** The tour's own card, which F6 reaches and which never counts as covering anything. */
export const TOUR_CARD = "data-tour-card";

/** Finds an open dialog. */
export const DIALOG = '[role="dialog"], [role="alertdialog"]';

const drawn = (element: Element): boolean => {
	const { width, height } = element.getBoundingClientRect();
	return width > 0 && height > 0 && (element.checkVisibility?.() ?? true);
};

/** The elements with a mark that are on screen, those in the pane you're in first. */
export const marked = (mark: TourMark): HTMLElement[] => {
	const found = [...document.querySelectorAll<HTMLElement>(`[data-tour="${mark}"]`)].filter(
		drawn
	);
	if (found.length < 2) return found;
	const active = (element: Element) => element.closest(".dv-active-group") !== null;
	return found.sort((a, b) => Number(active(b)) - Number(active(a)));
};

// The part of an element its scroll areas and the window leave in sight.
const inSight = (element: HTMLElement): Edges => {
	const around: Edges[] = [
		{ left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight },
	];
	for (let at = element.parentElement; at; at = at.parentElement) {
		const { overflowX, overflowY } = getComputedStyle(at);
		if (overflowX !== "visible" || overflowY !== "visible") around.push(insideOf(at));
	}
	return overlap(element.getBoundingClientRect(), around);
};

// Whether a press at a point lands on the element. A page without layout,
// as in tests, can't tell.
const pressable = (element: HTMLElement, x: number, y: number): boolean => {
	const hit = document.elementFromPoint?.(x, y);
	return !hit || element.contains(hit) || hit.closest(`[${TOUR_CARD}]`) !== null;
};

// How far in from a corner to try a press.
const INSET = 10;

const FIELDS = 'input:not([type="checkbox"], [type="radio"]), textarea, [contenteditable="true"]';

/** The parts of the page you can type in now: those of the dialog that's open, if one is. */
export const fieldsInReach = (): Edges[] => {
	const page = [...document.querySelectorAll(DIALOG)].at(-1) ?? document;
	return [...page.querySelectorAll<HTMLElement>(FIELDS)]
		.filter(drawn)
		.flatMap((field) => reachable(field) ?? []);
};

/** The part of the sidebar over New agent, or null while it's hidden. */
export const sidebarFoot = (): Edges | null => {
	const button = document.getElementById(SIDEBAR_ID)?.lastElementChild;
	if (!button || !drawn(button)) return null;
	const { left, top, right } = button.getBoundingClientRect();
	return { left, top: 0, right, bottom: top - 8 };
};

/** The part of an element you can press now, or null when it's out of sight or covered. */
export const reachable = (element: HTMLElement): Edges | null => {
	const box = inSight(element);
	if (box.right - box.left < 4 || box.bottom - box.top < 4) return null;
	const inX = Math.min(INSET, (box.right - box.left) / 2);
	const inY = Math.min(INSET, (box.bottom - box.top) / 2);
	const points = [
		[(box.left + box.right) / 2, (box.top + box.bottom) / 2],
		[box.left + inX, box.top + inY],
		[box.right - inX, box.bottom - inY],
	] as const;
	return points.some(([x, y]) => pressable(element, x, y)) ? box : null;
};
