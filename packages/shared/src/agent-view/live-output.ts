// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What a running command's row shows of its output, on the desktop and the
// phone: the last lines, without a click. A click opens all of it, and
// closing that by hand leaves only the row for as long as the command runs.
// Once it ended the row is one line again, unless you opened it.

import type { TimelineItem } from "../bindings";
import { useFold } from "./find-context";
import { isOpen } from "./format";
import { useKept } from "./kept";

// A progress bar can redraw one line for a long time. What's further back
// than this never shows.
const MOST = 8 * 1024;

/**
 * A text's last `count` lines, read from its end, so a long output costs no
 * more than a short one. A last line break makes no line.
 */
export const tailOf = (text: string, count: number): string => {
	const end = text.endsWith("\n") ? text.length - 1 : text.length;
	// Where the lines counted so far start, with the break before them.
	let from = end + 1;
	for (let left = count; left > 0 && from > 0; left--)
		from = from > 1 ? text.lastIndexOf("\n", from - 2) + 1 : 0;
	return text.slice(Math.max(from, end - MOST), end);
};

/** Whether a command's row is open, and the output it shows while it runs and isn't. */
export const useCommandOutput = (
	item: Extract<TimelineItem, { kind: "command" }>,
	lines: number
): {
	/** Whether all of its output shows. */
	readonly open: boolean;
	/** Whether find's active match is in it, which opens it too. */
	readonly held: boolean;
	readonly running: boolean;
	/** Its last lines so far, or null while there's nothing to show. */
	readonly live: string | null;
	readonly toggle: () => void;
} => {
	const [open, setOpen, held] = useFold(`open:${item.id}`, item.id);
	const [follows, setFollows] = useKept(`live:${item.id}`, true);
	const running = isOpen(item.status) && item.status !== "waiting";
	const tail = running && follows && !open ? tailOf(item.output, lines) : "";
	return {
		open,
		held,
		running,
		live: tail.trim() === "" ? null : tail,
		toggle: () => {
			if (open) setFollows(false);
			setOpen(!open);
		},
	};
};
