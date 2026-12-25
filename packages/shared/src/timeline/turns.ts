// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A timeline's rows, sorted into turns: which rows belong to one turn, which
// row sums it up, and whether it ended. The line that ends a turn and the
// fold of a finished one both read them.
//
// The rows are sorted once for each list of rows, which is replaced only
// when an item comes or goes. Text streaming in costs a lookup then.

import type { ItemId, TimelineItem } from "../bindings";
import { perSource } from "../lib/per-source";
import type { TimelineState } from "./apply";

/** One turn's rows. */
export type Turn = {
	/** The same for the life of the turn, to keep what's open in it under. */
	readonly key: string;
	/** Every row, in order. */
	readonly rows: ItemId[];
	/** Whether its first row is the message that started it. */
	readonly whole: boolean;
	/** The row that says how long it took. */
	summary: ItemId | null;
	/** Its last row that draws something. */
	last: ItemId;
	/** Whether it counts as the running turn once, so a later one ends it. */
	begun: boolean;
	/** Whether the timeline says it ended. If not, the agent's activity does. */
	ended: boolean;
	/** Whether you stopped it. */
	stopped: boolean;
	/**
	 * Set when rows without a turn of their own, such as notices, run on
	 * past the start of another, so they're no turn anyone would know.
	 */
	scattered: boolean;
};

/** An agent message that ended up empty, which draws nothing. */
export const isBlank = (item: TimelineItem): boolean =>
	item.kind === "assistant_message" && item.text.trim() === "" && !item.streaming;

/** A reply of the agent's own with words in it, or one about to have some. */
export const isReply = (
	item: TimelineItem
): item is Extract<TimelineItem, { kind: "assistant_message" }> =>
	item.kind === "assistant_message" && item.parent === null && !isBlank(item);

const sortTurns = ({ rows, items }: Pick<TimelineState, "rows" | "items">): readonly Turn[] => {
	const turns = new Map<string, Turn>();
	const all: Turn[] = [];
	// Items without a turn, such as all of a sub-agent's, go by the message
	// or the summary they come after.
	let stretch = 0;
	let running: Turn | null = null;
	// The turn that ran when each one's last row came in.
	const during = new Map<Turn, Turn | null>();
	for (const id of rows) {
		const item = items.get(id);
		if (!item) continue;
		const starts = item.kind === "user_message";
		if (item.turn === null && starts) stretch++;
		const name = item.turn ?? `:${stretch}`;
		let turn = turns.get(name);
		if (!turn) {
			// A message steered into the running turn gets a turn of its own
			// from some CLIs, but the turn goes on.
			if (starts && item.delivery === "steer" && running && !running.ended) turn = running;
			else {
				turn = {
					key: item.turn ?? id,
					rows: [],
					whole: starts && item.delivery !== "steer",
					summary: null,
					last: id,
					begun: false,
					ended: false,
					stopped: false,
					scattered: false,
				};
				all.push(turn);
			}
			turns.set(name, turn);
		}
		// A notice or a command you ran has no turn either, and ends none.
		if (!turn.begun && (item.turn !== null || starts || item.kind === "file_change")) {
			turn.begun = true;
			if (running) running.ended = true;
			running = turn;
		}
		if (item.turn === null) {
			if (during.has(turn) && during.get(turn) !== running) turn.scattered = true;
			during.set(turn, running);
		}
		turn.rows.push(id);
		if (!isBlank(item)) turn.last = id;
		// One under another item ends only what's nested there.
		if (item.parent !== null) continue;
		if (item.kind === "interrupted") {
			turn.ended = true;
			turn.stopped = true;
		}
		if (item.kind === "turn_summary") {
			turn.summary = id;
			turn.ended = true;
			if (item.turn === null) stretch++;
		}
	}
	return all;
};

/** The turns of a timeline's rows, oldest first. The same list until the rows change. */
export const turnsOf = perSource(sortTurns, ({ rows }) => rows);
