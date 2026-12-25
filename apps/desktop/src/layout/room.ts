// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The least a pane gets. A split that would leave any pane less doesn't
// happen, and dragging a border stops there. A pane that's smaller already,
// from a layout kept earlier or a window made smaller, stays as it is.

import type { DockviewApi, DockviewGroupPanel } from "dockview-react";

import type { SplitDirection } from "./commands";
import type { DropSide } from "./panes";

/** In pixels: a card's answers and the composer's buttons fit in it. */
export const LEAST_PANE = { width: 240, height: 200 } as const;

// What dockview gives a group by itself.
const DOCKVIEW_LEAST = { minimumWidth: 100, minimumHeight: 100 } as const;

// Groups sit a few pixels apart, which takes a little off each.
const GAP = 8;

// dockview's grid on the page: rows and columns of views, each a group or a
// row or column of its own.
const ROW = ".dv-split-view-container";
const VIEW = ".dv-view";

/** Which way a drop on a side splits, or null for the middle, which adds a tab. */
export const splitOf = (side: DropSide): SplitDirection | null =>
	side === "center" ? null : side === "left" || side === "right" ? "right" : "below";

/**
 * Whether splitting `group`, or the whole grid for null, leaves every pane
 * its least. dockview shares a row out evenly once another pane joins it,
 * so this counts the row's panes and not only the one that's split. `moved`
 * is the pane's own group when it leaves with the pane.
 */
export const hasRoom = (
	api: DockviewApi,
	group: DockviewGroupPanel | null,
	direction: SplitDirection,
	moved?: DockviewGroupPanel
): boolean => {
	const across = direction === "right";
	const least = (across ? LEAST_PANE.width : LEAST_PANE.height) - GAP;
	const size = (element: Element): number => {
		const { width, height } = element.getBoundingClientRect();
		return across ? width : height;
	};
	const docked = api.groups.filter((one) => one.api.location.type === "grid");
	const view = (group ?? docked[0])?.element.closest(VIEW);
	let row = view?.parentElement?.closest(ROW);
	if (!view || !row) return true;
	if (!group)
		for (let out = row.parentElement?.closest(ROW); out; out = out.parentElement?.closest(ROW))
			row = out;
	// A row that runs the same way takes the pane in. Another is halved.
	const joins = row.classList.contains("dv-horizontal") === across;
	const whole = joins || !group ? row : view;
	const inside = (part: Element) => docked.filter((one) => part.contains(one.element));
	const parts = (joins ? [...row.querySelectorAll(`:scope > * > ${VIEW}`)] : [whole]).filter(
		(part) => !moved || inside(part).some((one) => one !== moved)
	);
	// Not on screen yet.
	if (size(whole) === 0) return true;
	const share = size(whole) / (parts.length + 1);
	return (
		share >= least &&
		parts.every(
			(part) =>
				// Out of sight while another pane is maximized.
				size(part) === 0 ||
				inside(part).every((one) => (size(one.element) / size(part)) * share >= least)
		)
	);
};

/** Stops a border you drag where the panes beside it are at their least, until the returned call. */
export const holdLeast = (root: HTMLElement, api: DockviewApi): (() => void) => {
	const press = (event: PointerEvent) => {
		if (!(event.target instanceof Element) || !event.target.closest(".dv-sash")) return;
		const groups = api.groups.filter((one) => one.api.location.type === "grid");
		for (const one of groups)
			one.api.setConstraints({
				minimumWidth: Math.min(LEAST_PANE.width, one.api.width),
				minimumHeight: Math.min(LEAST_PANE.height, one.api.height),
			});
		const over = new AbortController();
		const done = () => {
			over.abort();
			for (const one of groups) one.api.setConstraints(DOCKVIEW_LEAST);
		};
		for (const end of ["pointerup", "pointercancel", "contextmenu"])
			root.ownerDocument.addEventListener(end, done, { signal: over.signal });
	};
	// Before the border itself hears of it, which reads the least sizes then.
	root.addEventListener("pointerdown", press, true);
	return () => root.removeEventListener("pointerdown", press, true);
};

/** Keeps a tab dragged over a pane from splitting one that has no room for it. */
export const refuseTightDrops = (api: DockviewApi): (() => void) => {
	const watching = api.onWillShowOverlay((event) => {
		// Beside another tab in the bar is a place among them, not a split.
		if (event.kind !== "content" && event.kind !== "edge") return;
		const direction = splitOf(event.position);
		if (!direction) return;
		const from = event.getData();
		const source = from?.groupId ? api.getGroup(from.groupId) : undefined;
		// A whole group moves, or a tab alone in its group.
		const leaves = !from?.panelId || source?.panels.length === 1;
		const into = event.kind === "edge" ? null : (event.group ?? null);
		if (
			!hasRoom(
				api,
				into as DockviewGroupPanel | null,
				direction,
				leaves ? (source as DockviewGroupPanel) : undefined
			)
		)
			event.preventDefault();
	});
	return () => watching.dispose();
};
