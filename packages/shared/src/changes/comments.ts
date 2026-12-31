// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Comments on lines of a diff, gathered until you put them in a message to
// the agent. Each keeps the lines as they were when you wrote it, so it
// still says what it's about once the agent has changed them, and it's
// marked then. They're kept on this device by agent, through a restart,
// until you add or remove them, and so is the one you're writing. Every
// window shares the store, so each write reads it again first and changes
// only its own agent's.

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

// A comment on a file's own lines compares with nothing.
const ON_FILE = "";

/** Lines of a file, `first` the number of the first one, for a comment on them. */
export const fileLinesTarget = (
	path: string,
	first: number,
	lines: readonly string[]
): CommentTarget => {
	const last = first + lines.length - 1;
	return {
		path,
		range: { start: { side: "new", line: first }, end: { side: "new", line: last } },
		quote: lines.map((line) => SIGN.context + line),
		lines: rangeText(String(first), String(last)),
		from: null,
		stamp: null,
		against: ON_FILE,
		base: null,
	};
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
	// One on a file's own lines says nothing of what a diff shows.
	if (comment.against === ON_FILE) return comment.changed;
	const file = changes.files.find((one) => one.path === comment.path);
	const sameView = comment.base === changes.base;
	if (file) {
		if (sameView) return !isCurrent(comment, file, changes.against);
		return file.stamp === comment.stamp ? comment.changed : true;
	}
	return sameView && changes.files_total <= changes.files.length ? true : comment.changed;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const isSpot = (value: unknown): value is DiffSpot =>
	isRecord(value) &&
	(value.side === "old" || value.side === "new") &&
	typeof value.line === "number";

const isNullable = (value: unknown): boolean => value === null || typeof value === "string";

const isWritten = (value: unknown): value is CommentTarget & Record<"text", string> =>
	isRecord(value) &&
	[value.path, value.text, value.lines, value.against].every(
		(part) => typeof part === "string"
	) &&
	isNullable(value.from) &&
	isNullable(value.base) &&
	isNullable(value.stamp) &&
	isRecord(value.range) &&
	isSpot(value.range.start) &&
	isSpot(value.range.end) &&
	Array.isArray(value.quote) &&
	value.quote.every((line) => typeof line === "string");

const isComment = (value: unknown): value is LineComment =>
	isWritten(value) &&
	"id" in value &&
	typeof value.id === "string" &&
	"changed" in value &&
	typeof value.changed === "boolean";

const isDraft = (value: unknown): value is CommentDraft =>
	isWritten(value) && "was" in value && (value.was === null || isComment(value.was));

export type CommentsState = {
	readonly comments: Readonly<Record<AgentId, readonly LineComment[]>>;
	/** What's being written, with no words yet or with some. */
	readonly drafts: Readonly<Record<AgentId, CommentDraft>>;
};

const EMPTY: CommentsState = { comments: {}, drafts: {} };

// What's stored. A garbled store, or an entry that isn't a comment, reads
// as none.
const parse = (text: string | null): CommentsState => {
	if (!text) return EMPTY;
	try {
		const value: unknown = JSON.parse(text);
		if (!isRecord(value) || value.version !== 1 || !isRecord(value.agents)) return EMPTY;
		const drafts = isRecord(value.drafts) ? value.drafts : {};
		return {
			comments: Object.fromEntries(
				Object.entries(value.agents).flatMap(([agent, list]) => {
					const comments = Array.isArray(list) ? list.filter(isComment) : [];
					return comments.length > 0 ? [[agent, comments]] : [];
				})
			),
			drafts: Object.fromEntries(
				Object.entries(drafts).flatMap(([agent, draft]) =>
					isDraft(draft) ? [[agent, draft]] : []
				)
			),
		};
	} catch {
		return EMPTY;
	}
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

const hasWords = (draft: CommentDraft): boolean => draft.text.trim() !== "";

const draftsWith = (drafts: CommentsState["drafts"], words: boolean): CommentsState["drafts"] =>
	Object.fromEntries(Object.entries(drafts).filter(([, draft]) => hasWords(draft) === words));

/** The comments kept in `storage`. */
export const createComments = (storage: DraftStorage): ChangesComments => {
	const read = (): CommentsState => {
		try {
			return parse(storage.read());
		} catch {
			// Unreadable storage holds no comments.
			return EMPTY;
		}
	};
	const store = createStore<CommentsState>(read);

	// A box with no words yet is only this window's, so it isn't stored and
	// stays open whatever is.
	const show = ({ comments, drafts }: CommentsState, changed: readonly AgentId[] = []) =>
		store.setState((shown) => ({
			comments,
			drafts: { ...without(draftsWith(shown.drafts, false), changed), ...drafts },
		}));
	const write = (state: CommentsState, changed: readonly AgentId[]) => {
		show(state, changed);
		try {
			const { comments: agents, drafts } = state;
			storage.write(JSON.stringify({ version: 1, agents, drafts: draftsWith(drafts, true) }));
		} catch {
			// Full or gone, so the comments last only while the app runs.
		}
	};

	const of = (agent: AgentId) => commentsOf(store.getState(), agent);
	const draftOf = (agent: AgentId) => store.getState().drafts[agent] ?? null;
	// An agent's comments and the one being written, in one write.
	const put = (agent: AgentId, list: readonly LineComment[], draft: CommentDraft | null) => {
		const stored = read();
		const comments = without(stored.comments, [agent]);
		const drafts = without(stored.drafts, [agent]);
		write(
			{
				comments: list.length > 0 ? { ...comments, [agent]: list } : comments,
				drafts: draft ? { ...drafts, [agent]: draft } : drafts,
			},
			[agent]
		);
	};

	// The comments with what's written among them, which with no words is dropped.
	const kept = (agent: AgentId): readonly LineComment[] => {
		const draft = draftOf(agent);
		if (!draft || !hasWords(draft)) return of(agent);
		const { was, ...rest } = draft;
		const comment: LineComment = {
			...rest,
			text: draft.text.trim(),
			id: was?.id ?? newUuid(),
			changed: was?.changed ?? false,
		};
		return [...of(agent).filter((one) => one.id !== comment.id), comment];
	};

	return {
		store,
		begin: (agent, target) => put(agent, kept(agent), { ...target, text: "", was: null }),
		type: (agent, text) => {
			const draft = draftOf(agent);
			if (draft) put(agent, of(agent), { ...draft, text });
		},
		keep: (agent) => {
			if (draftOf(agent)) put(agent, kept(agent), null);
		},
		cancel: (agent) => put(agent, of(agent), null),
		edit: (agent, id) => {
			const list = kept(agent);
			const was = list.find((one) => one.id === id);
			put(agent, list, was ? { ...was, was } : null);
		},
		remove: (agent, id) => {
			const draft = draftOf(agent);
			put(
				agent,
				of(agent).filter((one) => one.id !== id),
				draft?.was?.id === id ? null : draft
			);
		},
		take: (agent) => {
			const list = kept(agent);
			put(agent, [], null);
			return list.length === 0
				? null
				: { type: "snippet", title: commentsTitle(list), text: commentsMarkdown(list) };
		},
		judge: (agent, changes) => {
			const list = of(agent);
			const judged = list.map((one) => {
				const changed = changedIn(one, changes);
				return changed === one.changed ? one : { ...one, changed };
			});
			if (judged.some((one, i) => one !== list[i])) put(agent, judged, draftOf(agent));
		},
		drop: (agents) => {
			const { comments, drafts } = read();
			if (agents.some((agent) => agent in comments || agent in drafts))
				write(
					{ comments: without(comments, agents), drafts: without(drafts, agents) },
					agents
				);
		},
		reload: () => show(read()),
	};
};
