// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// An agent's output for a screen too small for the desktop's timeline: its
// last lines as text, or the feed, one row per item the timeline shows, each
// knowing its kind and the space above it, so a row can read its own item
// from the store and redraw alone.

import { t } from "../i18n";

import type { AttentionId, FileEdit, ItemId, TimelineItem } from "../bindings";
import { artifactLine } from "../agent-view/artifact-line";
import { routedLine } from "../agent-view/route";
import { artifactWords } from "../agent-view/tool-line";
import {
	forkLine,
	gapAbove,
	handoffLine,
	newSessionLine,
	rewindLine,
	openedLine,
	type RowKind,
	sentFilesLine,
	toolTarget,
	visualLine,
} from "../agent-view/format";
import { sentPieces, sentText } from "../pills/sent";
import type { TimelineState } from "./apply";
import type { Fold, FoldedRows } from "./folds";

/** Who a line is from. */
export type OutputSpeaker = "you" | "agent" | "tool" | "note";

/** One line of output. */
export type OutputLine = {
	/** The item it comes from. */
	readonly id: string;
	readonly speaker: OutputSpeaker;
	readonly text: string;
};

const TOOL_VERB: Partial<Record<TimelineItem["kind"], string>> = {
	get command() {
		return t("Ran");
	},
	get file_change() {
		return t("Edited");
	},
	get file_read() {
		return t("Read");
	},
	get search() {
		return t("Searched");
	},
	get web() {
		return t("Fetched");
	},
	get tool_call() {
		return t("Called");
	},
};

// A message you sent as text, each file it placed as its marker.
const sentLine = (item: Extract<TimelineItem, { kind: "user_message" }>): string => {
	const files = new Map(item.attachments.map((file) => [file.id, file]));
	return sentText(sentPieces(item), (id) => files.get(id));
};

/** The line an item reads as, or null for one that shows nothing here. */
export const outputLine = (item: TimelineItem): Omit<OutputLine, "id"> | null => {
	const artifact = artifactLine(item);
	if (artifact) {
		const link = artifact.url && artifact.url !== artifact.target ? ` ${artifact.url}` : "";
		return { speaker: "tool", text: `${artifactWords(item.status, artifact)}${link}` };
	}
	const verb = TOOL_VERB[item.kind];
	if (verb) return { speaker: "tool", text: `${verb} ${toolTarget(item) ?? ""}`.trim() };
	switch (item.kind) {
		case "user_message":
			return { speaker: "you", text: sentLine(item) };
		case "assistant_message":
			return item.text ? { speaker: "agent", text: item.text } : null;
		case "agent_attachments":
			return {
				speaker: "agent",
				text: item.text || sentFilesLine(item.attachments.length),
			};
		case "agent_update":
			return { speaker: "agent", text: t("Update: {{message}}", { message: item.message }) };
		case "plan":
			return { speaker: "agent", text: item.markdown };
		case "subagent":
			return {
				speaker: "tool",
				text: t("Started a subagent: {{item_description}}", {
					item_description: item.description,
				}),
			};
		case "approval":
			return { speaker: "note", text: item.title };
		case "question":
			return { speaker: "note", text: item.questions[0]?.text ?? t("Asked a question") };
		case "action":
			return {
				speaker: "note",
				text: t("Asked you to: {{title}}", { title: item.ask.title }),
			};
		case "error":
		case "notice":
			return { speaker: "note", text: item.message };
		case "interrupted":
			return { speaker: "note", text: t("Interrupted") };
		case "handoff":
			return { speaker: "note", text: handoffLine(item) };
		case "routed":
			return { speaker: "note", text: routedLine(item) };
		case "new_session":
			return { speaker: "note", text: newSessionLine() };
		case "fork":
			return { speaker: "note", text: forkLine(item.title) };
		case "rewind":
			return { speaker: "note", text: rewindLine() };
		case "agent_opened_file":
			return { speaker: "tool", text: openedLine(item) };
		case "agent_visual":
			return { speaker: "tool", text: visualLine(item) };
		default:
			return null;
	}
};

/** The last `count` lines of an agent's output, oldest first. */
export const recentOutput = (state: TimelineState, count = 40): OutputLine[] => {
	const lines: OutputLine[] = [];
	for (let i = state.rows.length - 1; i >= 0 && lines.length < count; i--) {
		const id = state.rows[i]!;
		const item = state.items.get(id);
		if (!item || item.parent !== null) continue;
		const line = outputLine(item);
		if (line) lines.push({ id, ...line });
	}
	return lines.reverse();
};

/** An approval or question in the feed, drawn as a card. */
export type FeedCard = Extract<TimelineItem, { kind: "approval" } | { kind: "question" }>;

/** Whether an item is a card. */
export const isCard = (item: TimelineItem): item is FeedCard =>
	item.kind === "approval" || item.kind === "question";

/** One row of the feed. */
export type FeedRow = {
	readonly id: string;
	readonly kind: RowKind;
	/** The space above it, in pixels. */
	readonly gap: number;
	/** The prompt it asks, for a card or an action's card. */
	readonly attention: AttentionId | null;
	/** What a finished turn's steps folded into, for the row that says so. */
	readonly fold?: Fold;
	/** Whether a fold already says how long the turn this row sums up took. */
	readonly told?: boolean;
	/** The turn's last row, when that folded and this is the last one left. */
	readonly end?: ItemId;
};

/**
 * The feed, oldest first, so the newest row sits at the bottom. With `keep`,
 * only the items it keeps, and with `folded`, the rows that leaves.
 */
export const feedRows = (
	state: Pick<TimelineState, "rows" | "items">,
	keep?: (item: TimelineItem) => boolean,
	folded?: FoldedRows
): FeedRow[] => {
	const rows: FeedRow[] = [];
	let before: RowKind | null = null;
	for (const id of folded?.rows ?? state.rows) {
		const fold = folded?.folds.get(id);
		if (fold) {
			rows.push({ id, kind: "fold", gap: gapAbove("fold", before), attention: null, fold });
			before = "fold";
			continue;
		}
		const item = state.items.get(id);
		if (!item || (keep && !keep(item))) continue;
		rows.push({
			id,
			kind: item.kind,
			gap: gapAbove(item.kind, before),
			attention: isCard(item) || item.kind === "action" ? item.attention : null,
			told: folded?.told.has(id),
			end: folded?.ends.get(id),
		});
		before = item.kind;
	}
	return rows;
};

/** The edit a card asks about, when it hangs under a file change. */
export const cardChanges = (state: TimelineState, card: FeedCard): readonly FileEdit[] | null => {
	const parent = card.parent !== null ? state.items.get(card.parent) : undefined;
	return parent?.kind === "file_change" ? parent.changes : null;
};

/** The ID of the feed row that shows an item, or null when the feed doesn't show it. */
export const feedRowFor = (state: TimelineState, id: string): string | null =>
	state.rows.includes(id) ? id : null;

/** Where the card for an attention event sits in the feed, or -1. */
export const feedIndexOf = (rows: readonly FeedRow[], attention: AttentionId): number =>
	rows.findIndex((row) => row.attention === attention);

/** The item whose card is for an attention event, or null while the timeline has none. */
export const cardFor = (
	{ rows, items }: Pick<TimelineState, "rows" | "items">,
	attention: AttentionId
): FeedCard | Extract<TimelineItem, { kind: "action" }> | null => {
	// One that waits sits near the end.
	for (let at = rows.length - 1; at >= 0; at -= 1) {
		const item = items.get(rows[at]!);
		if (item && (isCard(item) || item.kind === "action") && item.attention === attention)
			return item;
	}
	return null;
};

/** Where you are in the feed: null at its end, or the last row there when you left it. */
export type FeedAway = { readonly last: string | null } | null;

/** Where you are after a scroll that left you at the end, or not. */
export const feedAway = (was: FeedAway, rows: readonly FeedRow[], atEnd: boolean): FeedAway =>
	atEnd ? null : (was ?? { last: rows.at(-1)?.id ?? null });

/**
 * Where you are once the rows changed. The last row there when you left the
 * end can go, as when the agent is taken back to a message, and what's here
 * then isn't new.
 */
export const awayAfter = (away: FeedAway, rows: readonly FeedRow[]): FeedAway =>
	away === null || away.last === null || rows.some((row) => row.id === away.last)
		? away
		: { last: rows.at(-1)?.id ?? null };

/** Whether rows came in since you left the end. */
export const rowsSince = (away: FeedAway, rows: readonly FeedRow[]): boolean =>
	away !== null && (rows.at(-1)?.id ?? null) !== away.last;
