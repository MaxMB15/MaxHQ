// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The views a find shortcut can open find in: the agents', the terminals in
// them and the Changes panes. Each says where it sits in the page, and the shortcut picks the
// innermost one focus is in, then the outermost one in the active pane.

type Finder = {
	readonly element: Element;
	readonly open: () => void;
	readonly terminal: boolean;
};

const finders = new Set<Finder>();

/**
 * Lets the find shortcut open find in the view at `element`, which is a
 * terminal when `terminal` is set. Returns the undo.
 */
export const registerFinder = (
	element: Element,
	open: () => void,
	terminal = false
): (() => void) => {
	const finder = { element, open, terminal };
	finders.add(finder);
	return () => {
		finders.delete(finder);
	};
};

/**
 * The call that opens find for the find shortcut: in the innermost view
 * that holds focus, such as a terminal in an agent view, else the
 * outermost one in the active pane, else the only outermost one. A view in
 * a background tab is out of the page, and find never opens where you can't
 * see it. Null when there's no such view.
 */
export const finderFor = (focus: Element | null, pane: Element | null): (() => void) | null => {
	const all = [...finders].filter((finder) => finder.element.isConnected);
	const inside = (outer: Finder, inner: Finder) =>
		outer !== inner && outer.element.contains(inner.element);
	const holding = focus ? all.filter((finder) => finder.element.contains(focus)) : [];
	const outermost = all.filter((finder) => !all.some((other) => inside(other, finder)));
	const found =
		holding.find((finder) => !holding.some((other) => inside(finder, other))) ||
		(pane && outermost.find((finder) => pane.contains(finder.element))) ||
		(outermost.length === 1 ? outermost[0] : undefined);
	return found?.open ?? null;
};

/** Whether focus is in a terminal, where the find shortcut takes Shift too off a Mac. */
export const inTerminal = (focus: Element | null): boolean =>
	focus !== null &&
	[...finders].some((finder) => finder.terminal && finder.element.contains(focus));
