// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What a running command's row shows of its output, on the desktop and the
// phone: the last lines, which come by themselves. The row counts as open
// then, so a click closes it for as long as the command runs, and the next
// one opens all of the output. Once the command ended the row is one line
// again, unless you opened it.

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

/** What a command's row shows under itself. */
export const useCommandOutput = (
	item: Extract<TimelineItem, { kind: "command" }>,
	lines: number
): {
	/** Whether anything shows under the row: all of the output, or the last lines so far. */
	readonly open: boolean;
	/** Whether find's active match is in the output, which opens all of it. */
	readonly held: boolean;
	readonly running: boolean;
	/** The last lines so far, or null when that isn't what shows. */
	readonly live: string | null;
	/** Whether there's more than those lines. */
	readonly more: boolean;
	/** What a click on the row does: closes what shows, or opens all of the output. */
	readonly toggle: () => void;
	/** Opens all of the output in place of its last lines. */
	readonly showAll: () => void;
} => {
	const [all, setAll, held] = useFold(`open:${item.id}`, item.id);
	const [follows, setFollows] = useKept(`live:${item.id}`, true);
	const running = isOpen(item.status) && item.status !== "waiting";
	const tail = running && follows && !all ? tailOf(item.output, lines) : "";
	const live = tail.trim() === "" ? null : tail;
	const open = all || live !== null;
	return {
		open,
		held,
		running,
		live,
		more: live !== null && live.length < item.output.trimEnd().length,
		toggle: () => {
			if (open) setFollows(false);
			setAll(!open);
		},
		showAll: () => setAll(true),
	};
};
