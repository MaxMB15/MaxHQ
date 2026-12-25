// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Comments on lines of a diff, gathered until you put them in a message to
// the agent. Each keeps the lines as they were when you wrote it, so it
// still says what it's about once the agent has changed them, and it's
// marked then. They're kept on this device by agent, through a restart,
// until you add or remove them. Every window shares the store, so each
// write reads it again first and changes only its own agent's.

import { createStore, type StoreApi } from "zustand/vanilla";

import { inlineCode } from "../agent-view/tool-line";
import type { AgentId, Changes } from "../bindings";
import type { DraftStorage } from "../composer/saved-drafts";
import { formatNumber, t } from "../i18n";
import { nameOf } from "../folders/path";
import { newUuid } from "../lib/uuid";
import type { SnippetPill } from "../pills/draft";
import { patchLines } from "../timeline/diff";
import { filesText } from "./look";
import { type HeldPatch, isCurrent } from "./reader";

/** A side of a diff: the file before, or after. */
export type DiffSide = "old" | "new";

/** A line of a diff, by its number on one side. */
export type DiffSpot = { readonly side: DiffSide; readonly line: number };

/** Lines of a diff, the first one shown first. */
export type DiffRange = { readonly start: DiffSpot; readonly end: DiffSpot };

/** The lines a comment is about, as the diff showed them. */
export type QuotedLines = {
	readonly range: DiffRange;
	/** The lines, each with its sign. */
	readonly quote: readonly string[];
	/** Their numbers in words, such as "lines 12 to 16". */
	readonly lines: string;
};

/** What a comment is about, and what the patch was read against. */
export type CommentTarget = QuotedLines &
	Pick<HeldPatch, "from" | "stamp" | "against"> & {
		readonly path: string;
		/** The branch the list compared with, or null for the last commit. */
		readonly base: string | null;
	};

export type LineComment = CommentTarget & {
	readonly id: string;
	readonly text: string;
	/** Whether its lines may read differently now. */
	readonly changed: boolean;
};

/** The comment being written. */
export type CommentDraft = CommentTarget & {
	readonly text: string;
	/** The comment it was, when you're changing one. */
	readonly was: LineComment | null;
};

/** The most lines a message quotes for one comment. Its numbers still name them all. */
export const MAX_QUOTED = 100;

/** A line of a patch with its sign, and its number on each side that has it. A hunk's header has neither. */
export type PatchRow = {
	readonly old: number | null;
	readonly new: number | null;
	readonly text: string;
};

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;
const SIGN = { add: "+", remove: "-", context: " ", hunk: "" } as const;

/** The patch's lines with their numbers on both sides. */
export const patchRows = (patch: string): PatchRow[] => {
	let before = 0;
	let after = 0;
	return patchLines(patch).map(({ type, text }) => {
		const signed = SIGN[type] + text;
		if (type === "hunk") {
			const hunk = HUNK.exec(text);
			before = Number(hunk?.[1] ?? 0);
			after = Number(hunk?.[2] ?? 0);
			return { old: null, new: null, text: signed };
		}
		return {
			old: type === "add" ? null : before++,
			new: type === "remove" ? null : after++,
			text: signed,
		};
	});
};

const rowAt = (rows: readonly PatchRow[], spot: DiffSpot): number =>
	rows.findIndex((row) => row[spot.side] === spot.line);

// Numbers go in as text, so line 1234 doesn't read as 1,234.
const rangeText = (from: string, to: string): string =>
	from === to ? t("line {{line}}", { line: from }) : t("lines {{from}} to {{to}}", { from, to });

const linesText = (rows: readonly PatchRow[]): string => {
	const numbers = (side: DiffSide) => rows.flatMap((row) => row[side] ?? []);
	const added = numbers("new");
	const gone = added.length === 0;
	const all = gone ? numbers("old") : added;
	const from = String(all[0]);
	const to = String(all.at(-1));
	if (!gone) return rangeText(from, to);
	return from === to
		? t("removed line {{line}}", { line: from })
		: t("removed lines {{from}} to {{to}}", { from, to });
};

/**
 * The lines between two spots of a patch, whichever comes first. Null when
 * the patch doesn't show one of them.
 */
export const quotedLines = (patch: string, a: DiffSpot, b: DiffSpot): QuotedLines | null => {
	const rows = patchRows(patch);
	const first = rowAt(rows, a);
	const last = rowAt(rows, b);
	if (first < 0 || last < 0) return null;
	const [start, end] = first <= last ? [a, b] : [b, a];
	const picked = rows.slice(Math.min(first, last), Math.max(first, last) + 1);
	return {
		range: { start, end },
		quote: picked.map((row) => row.text),
		lines: linesText(picked),
	};
};

// Lines of a file as the agent reads them: where they are, then the lines
// in a fence longer than any run of backticks in them.
const quotedMarkdown = (
	path: string,
	where: string,
	lines: readonly string[],
	language: string
): string => {
	const quote = lines.slice(0, MAX_QUOTED);
	if (quote.length < lines.length) quote.push("…");
	const body = quote.join("\n");
	const longest = Math.max(2, ...(body.match(/`+/g) ?? []).map((run) => run.length));
	const fence = "`".repeat(longest + 1);
	return `${inlineCode(path)}, ${where}:\n\n${fence}${language}\n${body}\n${fence}`;
};

/** One comment as the agent reads it: where, the lines as a diff, then your words. */
const commentMarkdown = (comment: LineComment): string => {
	const note = comment.changed ? ` ${t("(changed since)")}` : "";
	const where = comment.lines + note;
	return `${quotedMarkdown(comment.path, where, comment.quote, "diff")}\n\n${comment.text}`;
};

/** Lines of a file as Markdown for a message, `first` the number of the first one. */
export const fileLinesMarkdown = (
	path: string,
	first: number,
	lines: readonly string[]
): string => {
	const last = first + lines.length - 1;
	return quotedMarkdown(path, rangeText(String(first), String(last)), lines, "");
};

/** Comments as the Markdown of a message, in the order of their files and lines. */
export const commentsMarkdown = (comments: readonly LineComment[]): string =>
	inOrder(comments).map(commentMarkdown).join("\n\n");

/** What comments' pill says, such as "2 comments on cache.rs". */
const commentsTitle = (comments: readonly LineComment[]): string => {
	const paths = new Set(comments.map((comment) => comment.path));
	const [only = ""] = paths;
	return t("{{countText}} comments on {{where}}", {
		count: comments.length,
		countText: formatNumber(comments.length),
		where: paths.size === 1 ? nameOf(only) : filesText(paths.size),
	});
};

/** Comments by file, then from the top of the file down. */
export const inOrder = (comments: readonly LineComment[]): LineComment[] =>
	[...comments].sort(
		(a, b) =>
			(a.path < b.path ? -1 : a.path > b.path ? 1 : 0) ||
			a.range.start.line - b.range.start.line
	);

/** Whether a comment's lines are the ones this patch shows, so it can sit under them. */
export const sitsIn = (target: CommentTarget, path: string, held: HeldPatch): boolean =>
	target.path === path &&
	target.stamp === held.stamp &&
	target.against === held.against &&
	target.from === held.from;

/**
 * Whether a comment's lines may read differently in `changes`. A list that
 * compares with something else than the one it was written on can tell only
 * that the file itself changed, and one cut short can't tell that a file
 * it leaves out has no changes now, so the comment stays as it was then.
 */
const changedIn = (comment: LineComment, changes: Changes): boolean => {
	const file = changes.files.find((one) => one.path === comment.path);
	const sameView = comment.base === changes.base;
	if (file) {
		if (sameView) return !isCurrent(comment, file, changes.against);
		return file.stamp === comment.stamp ? comment.changed : true;
	}
	return sameView && changes.files_total <= changes.files.length ? true : comment.changed;
};

type Stored = Readonly<Record<AgentId, readonly LineComment[]>>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const isSpot = (value: unknown): value is DiffSpot =>
	isRecord(value) &&
	(value.side === "old" || value.side === "new") &&
	typeof value.line === "number";

const isNullable = (value: unknown): boolean => value === null || typeof value === "string";

const isComment = (value: unknown): value is LineComment =>
	isRecord(value) &&
	[value.id, value.path, value.text, value.lines, value.against].every(
		(part) => typeof part === "string"
	) &&
	isNullable(value.from) &&
	isNullable(value.base) &&
	isNullable(value.stamp) &&
	typeof value.changed === "boolean" &&
	isRecord(value.range) &&
	isSpot(value.range.start) &&
	isSpot(value.range.end) &&
	Array.isArray(value.quote) &&
	value.quote.every((line) => typeof line === "string");

// The stored comments. A garbled store, or an entry that isn't a comment,
// reads as none.
const parse = (text: string | null): Stored => {
	if (!text) return {};
	try {
		const value: unknown = JSON.parse(text);
		if (!isRecord(value) || value.version !== 1 || !isRecord(value.agents)) return {};
		return Object.fromEntries(
			Object.entries(value.agents).flatMap(([agent, list]) => {
				const comments = Array.isArray(list) ? list.filter(isComment) : [];
				return comments.length > 0 ? [[agent, comments]] : [];
			})
		);
	} catch {
		return {};
	}
};

export type CommentsState = {
	readonly comments: Stored;
	readonly drafts: Readonly<Record<AgentId, CommentDraft>>;
};

export type ChangesComments = {
	readonly store: StoreApi<CommentsState>;
	/** Starts a comment on these lines. One with words in it already is kept as a comment first. */
	readonly begin: (agent: AgentId, target: CommentTarget) => void;
	readonly type: (agent: AgentId, text: string) => void;
	/** Keeps what's written as a comment. With no words it's dropped. */
	readonly keep: (agent: AgentId) => void;
	/** Drops what's written. A comment you were changing stays as it was. */
	readonly cancel: (agent: AgentId) => void;
	/** Opens a comment to change its words. */
	readonly edit: (agent: AgentId, id: string) => void;
	readonly remove: (agent: AgentId, id: string) => void;
	/** Takes an agent's comments as a pill for its message, or null when there are none. */
	readonly take: (agent: AgentId) => SnippetPill | null;
	/** Marks the comments whose lines changed since they were written. */
	readonly judge: (agent: AgentId, changes: Changes) => void;
	/** Drops the comments of agents that are gone. */
	readonly drop: (agents: readonly AgentId[]) => void;
	/** Reads the store again, after another window wrote it. */
	readonly reload: () => void;
};

/** An agent's comments, the same empty list when it has none. */
export const commentsOf = (state: CommentsState, agent: AgentId): readonly LineComment[] =>
	state.comments[agent] ?? NONE;

const NONE: readonly LineComment[] = [];

const without = <T>(record: Readonly<Record<string, T>>, keys: readonly string[]) =>
	Object.fromEntries(Object.entries(record).filter(([key]) => !keys.includes(key)));

/** The comments kept in `storage`. */
export const createComments = (storage: DraftStorage): ChangesComments => {
	const read = (): Stored => {
		try {
			return parse(storage.read());
		} catch {
			// Unreadable storage holds no comments.
			return {};
		}
	};
	const store = createStore<CommentsState>(() => ({ comments: read(), drafts: {} }));

	const write = (agents: Stored) => {
		store.setState({ comments: agents });
		try {
			storage.write(JSON.stringify({ version: 1, agents }));
		} catch {
			// Full or gone, so the comments last only while the app runs.
		}
	};

	const set = (agent: AgentId, list: readonly LineComment[]) => {
		const rest = without(read(), [agent]);
		write(list.length > 0 ? { ...rest, [agent]: list } : rest);
	};
	const of = (agent: AgentId) => commentsOf(store.getState(), agent);

	const setDraft = (agent: AgentId, draft: CommentDraft | null) => {
		const rest = without(store.getState().drafts, [agent]);
		store.setState({ drafts: draft ? { ...rest, [agent]: draft } : rest });
	};

	const cancel = (agent: AgentId) => setDraft(agent, null);

	const keep = (agent: AgentId) => {
		const draft = store.getState().drafts[agent];
		if (!draft) return;
		const { was, ...rest } = draft;
		const text = draft.text.trim();
		setDraft(agent, null);
		if (text === "") return;
		const comment: LineComment = {
			...rest,
			text,
			id: was?.id ?? newUuid(),
			changed: was?.changed ?? false,
		};
		set(agent, [...of(agent).filter((one) => one.id !== comment.id), comment]);
	};

	return {
		store,
		begin: (agent, target) => {
			keep(agent);
			setDraft(agent, { ...target, text: "", was: null });
		},
		type: (agent, text) => {
			const draft = store.getState().drafts[agent];
			if (draft) setDraft(agent, { ...draft, text });
		},
		keep,
		cancel,
		edit: (agent, id) => {
			keep(agent);
			const was = of(agent).find((one) => one.id === id);
			if (was) setDraft(agent, { ...was, was });
		},
		remove: (agent, id) => {
			if (store.getState().drafts[agent]?.was?.id === id) cancel(agent);
			set(
				agent,
				of(agent).filter((one) => one.id !== id)
			);
		},
		take: (agent) => {
			keep(agent);
			const list = of(agent);
			if (list.length === 0) return null;
			set(agent, []);
			return { type: "snippet", title: commentsTitle(list), text: commentsMarkdown(list) };
		},
		judge: (agent, changes) => {
			const list = of(agent);
			const judged = list.map((one) => {
				const changed = changedIn(one, changes);
				return changed === one.changed ? one : { ...one, changed };
			});
			if (judged.some((one, i) => one !== list[i])) set(agent, judged);
		},
		drop: (agents) => {
			const stored = read();
			if (agents.some((agent) => agent in stored)) write(without(stored, agents));
		},
		reload: () => store.setState({ comments: read() }),
	};
};
