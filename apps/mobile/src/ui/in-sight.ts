// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

/** Where something is on the screen, from its top, in points. */
export type Span = { readonly top: number; readonly height: number };

/** The room left under a field that was brought into sight. */
const ROOM = 12;

/**
 * How far down to scroll a list so its field shows, or null when it shows
 * already. `list` is the part of the screen the list has, and `content` is
 * where what it scrolls starts, which is over the list once it's scrolled.
 */
export const offsetToShow = (list: Span, content: number, field: Span): number | null => {
	const under = field.top + field.height + ROOM - (list.top + list.height);
	return under > 0 ? list.top - content + under : null;
};
