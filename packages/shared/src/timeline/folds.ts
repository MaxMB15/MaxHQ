// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What of a finished turn folds into one line, such as "Worked for 6 min ·
// 24 steps", so a long conversation reads as your messages and the answers.
// How much folds is a setting (settings/steps.ts), off at first.
//
// Only what you'd skip folds: thinking, tool calls that worked out, prompts
// you dealt with, and with "answer" what the agent wrote on the way. Anything
// else stays where it is, a kind added later too: what still runs or waits
// on you, a prompt that ended without you, what you said, errors and notices,
// plans, files, visuals and pages the agent sent, sub-agents, agents it
// started or moved, and the marks of a fork, a rewind and a move. A failure
// stays unless the same thing worked later (tries.ts), and the line counts
// the rest. A turn without an answer doesn't fold, since its steps are all
// there is to say what happened.

import type { ItemId, TimelineItem } from "../bindings";
import { agentToolOf } from "../agent-view/agent-tools";
import { isOpen } from "../agent-view/format";
import { visualsIn } from "../visuals/fence";
import type { TimelineState } from "./apply";
import { stepFailed, triesOf } from "./tries";
import { isBlank, isReply, type Turn } from "./turns";

/**
 * How much of a finished turn shows: everything, everything it wrote with
 * the steps folded, or only the answer.
 */
export type StepsShown = "all" | "messages" | "answer";

/** What folds of one turn. */
export type FoldedTurn = {
	readonly turn: Turn;
	/** The rows that fold. */
	readonly hidden: ReadonlySet<ItemId>;
	/** The first of them, where the line goes. */
	readonly first: ItemId;
	/** How many steps that is, less the replies that say nothing. */
	readonly steps: number;
	/** How many of them failed. */
	readonly failed: number;
	/** How long the turn took, when anything says. */
	readonly took: number | null;
};

/** The fewest steps worth a line of their own, which takes as much room as one. */
const FEWEST = 2;

/** Whether an item may change without the rows changing, as one that still runs. */
const unsettled = (item: TimelineItem): boolean =>
	isOpen(item.status) ||
	(item.kind === "assistant_message" && item.streaming) ||
	(item.kind === "todos" && !allDone(item));

const allDone = (item: Extract<TimelineItem, { kind: "todos" }>): boolean =>
	item.todos.every((todo) => todo.state === "done");

// A picture or a diagram in a message's Markdown.
const DRAWS = /!\[|<img\b|^\s*(?:```|~~~)\s*mermaid/im;

const draws = (text: string): boolean => DRAWS.test(text) || visualsIn(text).length > 0;

/** Whether a tool call changed something outside: a page of yours, or an agent of its own. */
const reachedOut = (item: Extract<TimelineItem, { kind: "tool_call" }>): boolean => {
	if (item.artifact?.action === "publish" || item.artifact?.action === "delete") return true;
	const tool = agentToolOf(item.server, item.name);
	return tool === "start_agent" || tool === "move_agent";
};

/** The replies that come right after a message you steered in, which they answer. */
const repliesToYou = (items: readonly TimelineItem[]): ReadonlySet<TimelineItem> => {
	const replies = new Set<TimelineItem>();
	let asked = false;
	for (const item of items) {
		if (item.kind === "user_message") asked = item.delivery === "steer";
		else if (asked && isReply(item)) {
			replies.add(item);
			asked = false;
		}
	}
	return replies;
};

/** How long a turn took: as its summary says, or from your message to its last step. */
const tookOf = (turn: Turn, items: readonly TimelineItem[]): number | null => {
	const summary = items.find((item) => item.id === turn.summary);
	if (summary?.kind === "turn_summary" && summary.duration_ms !== null)
		return summary.duration_ms;
	const from = turn.whole ? (items[0]?.started_at ?? items[0]?.completed_at ?? null) : null;
	if (from === null) return null;
	const to = items.reduce((last, item) => Math.max(last, item.completed_at ?? 0), 0);
	return to > from ? to - from : null;
};

/**
 * What folds of a turn that's over, or null when nothing worth it does.
 * `watch` hears each item that may still change what does.
 */
export const foldTurn = (
	state: Pick<TimelineState, "items">,
	turn: Turn,
	shown: Exclude<StepsShown, "all">,
	watch: (item: TimelineItem) => void
): FoldedTurn | null => {
	const items = turn.rows.flatMap((id) => state.items.get(id) ?? []);
	for (const item of items) if (unsettled(item)) watch(item);
	const answer = items.filter(isReply).at(-1);
	if (answer ? answer.streaming : !turn.stopped) return null;
	const yours = shown === "answer" ? repliesToYou(items) : null;

	const folds = (item: TimelineItem): boolean => {
		if (isOpen(item.status)) return false;
		// What sits under a sub-agent is a step of its own.
		const nested = item.parent !== null;
		switch (item.kind) {
			case "tool_call":
				return !reachedOut(item);
			case "command":
			case "file_change":
			case "file_read":
			case "search":
			case "web":
			case "reasoning":
			case "compaction":
				return true;
			// One that ended without you is worth knowing.
			case "approval":
				return item.decided !== null;
			case "action":
				return item.end?.state === "done";
			case "assistant_message":
				if (nested || isBlank(item)) return true;
				return yours !== null && item !== answer && !yours.has(item) && !draws(item.text);
			// What's left to do is worth knowing.
			case "todos":
				return allDone(item);
			case "turn_summary":
				return nested;
			default:
				return false;
		}
	};

	const hidden = new Set<ItemId>();
	const worked = new Set<string>();
	let first: ItemId | null = null;
	let steps = 0;
	let failed = 0;
	// From the end, so a failure knows whether the same thing worked after.
	for (const item of [...items].reverse()) {
		const tries = triesOf(item);
		const fails = stepFailed(item);
		if (item.status === "completed" && !fails) for (const each of tries) worked.add(each);
		if (fails && item.parent === null && !tries.every((each) => worked.has(each))) continue;
		if (!folds(item)) continue;
		hidden.add(item.id);
		first = item.id;
		if (isBlank(item)) continue;
		steps++;
		if (fails) failed++;
	}
	if (first === null || steps < FEWEST) return null;
	return { turn, hidden, first, steps, failed, took: tookOf(turn, items) };
};

/** One turn's line in the list, as a row of its own. */
export type Fold = Pick<FoldedTurn, "steps" | "failed" | "took"> & {
	/** Its row, which no item has. */
	readonly id: string;
	/** Its turn's key. */
	readonly key: string;
	readonly open: boolean;
};

/** The rows of a timeline with its finished turns folded. */
export type FoldedRows = {
	/** The rows to show, in order: the items' IDs, and each fold's own. */
	readonly rows: readonly string[];
	/** The folds among the rows, by row. */
	readonly folds: ReadonlyMap<string, Fold>;
	/** The summaries whose fold already says how long the turn took. */
	readonly told: ReadonlySet<ItemId>;
	/** A turn's last row that shows, with the last one it has when that folded. */
	readonly ends: ReadonlyMap<ItemId, ItemId>;
};

// No item's ID starts with a colon.
const FOLD_ROW = ":fold:";

/** Whether a row is a fold's own rather than an item's. */
export const isFoldRow = (row: string): boolean => row.startsWith(FOLD_ROW);

const NO_FOLDS: Omit<FoldedRows, "rows"> = { folds: new Map(), told: new Set(), ends: new Map() };

/** The rows as they are, with nothing folded. */
export const unfolded = (rows: readonly ItemId[]): FoldedRows => ({ rows, ...NO_FOLDS });

/** Puts each fold in front of what it folds, and leaves that out unless it's open. */
export const foldedRows = (
	{ rows }: Pick<TimelineState, "rows">,
	turns: Iterable<FoldedTurn>,
	opened: ReadonlySet<string>
): FoldedRows => {
	const at = new Map<ItemId, Fold>();
	const gone = new Set<ItemId>();
	const told = new Set<ItemId>();
	const ends = new Map<ItemId, ItemId>();
	for (const { turn, hidden, first, steps, failed, took } of turns) {
		const open = opened.has(turn.key);
		at.set(first, { id: `${FOLD_ROW}${turn.key}`, key: turn.key, steps, failed, took, open });
		if (turn.summary !== null && took !== null) told.add(turn.summary);
		if (open) continue;
		for (const id of hidden) gone.add(id);
		if (hidden.has(turn.last)) {
			const last = turn.rows.filter((id) => !hidden.has(id)).at(-1);
			if (last !== undefined) ends.set(last, turn.last);
		}
	}
	if (at.size === 0) return unfolded(rows);
	const shown: string[] = [];
	for (const id of rows) {
		const fold = at.get(id);
		if (fold) shown.push(fold.id);
		if (!gone.has(id)) shown.push(id);
	}
	const folds = new Map([...at.values()].map((fold) => [fold.id, fold] as const));
	return { rows: shown, folds, told, ends };
};
