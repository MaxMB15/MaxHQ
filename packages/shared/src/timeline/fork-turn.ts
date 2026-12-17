// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The turns "Fork from here" can fork after, and the reply its button sits
// on: the last one of each turn that ended.
//
// maxd forks after the turn of the message that started it. A message you
// steered into a running turn can have a turn of its own, and so can what
// the agent says after it, so a turn here runs from one message that
// started one to the next.
//
// The rows are sorted into turns once for each list of rows, so a row costs
// a lookup while text streams in.

import type { ItemId, TimelineItem, TurnId } from "../bindings";
import type { TimelineState } from "./apply";

/** Which turns can be forked after: none, the ones before the newest while that runs, or any. */
export type Forkable = "none" | "earlier" | "any";

/** The rows of one turn, as far as a fork needs them. */
type Turn = {
	/** The message that started it, or for a turn whose start hasn't loaded, its first row with a turn. */
	readonly start: ItemId;
	/** The agent's own replies, oldest first. */
	readonly replies: ItemId[];
	/** How many turns there are up to this one. */
	readonly place: number;
};

type Turns = {
	readonly all: readonly Turn[];
	readonly byReply: ReadonlyMap<ItemId, Turn>;
	/** Where the CLI went on in a session of its own, with the number of turns before each. */
	readonly breaks: readonly { readonly id: ItemId; readonly after: number }[];
};

const isSteer = (item: TimelineItem): boolean =>
	item.kind === "user_message" && item.delivery === "steer";

const sortTurns = ({ rows, items }: Pick<TimelineState, "rows" | "items">): Turns => {
	const all: Turn[] = [];
	const byReply = new Map<ItemId, Turn>();
	const breaks: { id: ItemId; after: number }[] = [];
	for (const id of rows) {
		const item = items.get(id);
		if (!item || item.parent !== null) continue;
		const anew = item.kind === "rewind" && item.session !== "copy";
		if (item.kind === "handoff" || item.kind === "new_session" || anew) {
			breaks.push({ id, after: all.length });
			continue;
		}
		const starts = item.kind === "user_message" && !isSteer(item);
		if (starts || (all.length === 0 && item.turn !== null && !isSteer(item))) {
			all.push({ start: id, replies: [], place: all.length + 1 });
		}
		const turn = all.at(-1);
		if (turn && item.kind === "assistant_message") {
			turn.replies.push(id);
			byReply.set(id, turn);
		}
	}
	return { all, byReply, breaks };
};

// A list of rows is replaced only when an item comes or goes.
const sorted = new WeakMap<TimelineState["rows"], Turns>();

const turnsOf = (state: TimelineState): Turns => {
	let turns = sorted.get(state.rows);
	if (!turns) {
		turns = sortTurns(state);
		sorted.set(state.rows, turns);
	}
	return turns;
};

// The turn's last reply with words in it, or null while it streams in.
const lastReply = (state: TimelineState, turn: Turn): ItemId | null => {
	for (let i = turn.replies.length - 1; i >= 0; i--) {
		const id = turn.replies[i]!;
		const item = state.items.get(id);
		if (item?.kind !== "assistant_message") continue;
		if (item.streaming) return null;
		if (item.text.trim() !== "") return id;
	}
	return null;
};

// The turn's ID when it can be forked after. The CLI's session holds only
// what came after the agent last moved to another vendor or started fresh.
const idOf = (state: TimelineState, turn: Turn, forkable: Forkable): TurnId | null => {
	const { all, breaks } = turnsOf(state);
	if (forkable === "none" || (forkable === "earlier" && turn.place === all.length)) return null;
	const left = breaks.some(
		({ id, after }) => after >= turn.place && state.items.get(id)?.status !== "canceled"
	);
	return left ? null : (state.items.get(turn.start)?.turn ?? null);
};

/**
 * The turn to fork after from the reply in row `id`, or null for any row but
 * the last reply of a turn that can be forked after.
 */
export const forkTurnAt = (state: TimelineState, id: ItemId, forkable: Forkable): TurnId | null => {
	const turn = turnsOf(state).byReply.get(id);
	return turn && lastReply(state, turn) === id ? idOf(state, turn, forkable) : null;
};

/** The newest turn that can be forked after and has a reply, or null when there's none. */
export const lastForkTurn = (state: TimelineState, forkable: Forkable): TurnId | null => {
	const { all } = turnsOf(state);
	for (let i = all.length - 1; i >= 0; i--) {
		const turn = all[i]!;
		const id = idOf(state, turn, forkable);
		if (id !== null && lastReply(state, turn) !== null) return id;
	}
	return null;
};
