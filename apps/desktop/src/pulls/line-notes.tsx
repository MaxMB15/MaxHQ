// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Your comments on lines of a PR's files, which go with your review. They're
// written and shown the way comments on an agent's changes are, and kept on
// this Mac by PR until the review goes or you remove them. One written on an
// earlier version of the PR stays out of the diff and of the review, since
// its lines may have moved.

import { useMemo } from "react";
import { useStore } from "zustand";

import type { DiffComments } from "@/agent-view/diff-view";
import { CommentBox, CommentNote } from "@/changes/comments";
import { storageAt } from "@/lib/window-storage";
import type { PullKey, ReviewLine } from "@maxhq/shared/bindings";
import {
	type ChangesComments,
	commentsOf,
	createComments,
	inOrder,
	type LineComment,
	quotedLines,
	sitsIn,
} from "@maxhq/shared/changes/comments";
import { keyHost } from "@maxhq/shared/forge/forges";

/** The storage key of the comments. */
export const REVIEW_KEY = "maxhq.review-comments";

/** The window's comments on PRs. */
export const reviewNotes: ChangesComments = createComments(storageAt(REVIEW_KEY));

/** What a PR's comments are kept under. */
export const notesKey = (key: PullKey): string =>
	`${keyHost(key)}/${key.repo.toLowerCase()}#${key.number}`;

const DRAFT = "draft";

/** Your comments on a file's diff at the PR's head `sha`, or undefined while it takes none. */
export const useFileNotes = (
	key: PullKey,
	sha: string | null,
	path: string,
	patch: string | null
): DiffComments | undefined => {
	const kept = notesKey(key);
	const list = useStore(reviewNotes.store, (state) => commentsOf(state, kept));
	const drafted = useStore(reviewNotes.store, (state) => state.drafts[kept] ?? null);
	return useMemo(() => {
		if (sha === null || patch === null) return undefined;
		const held = { from: null, stamp: sha, against: sha, patch, missing: null };
		const draft = drafted && sitsIn(drafted, path, held) ? drafted : null;
		const here = list.filter((one) => one.id !== draft?.was?.id && sitsIn(one, path, held));
		return {
			selected: draft?.range ?? null,
			onSelect: (a, b) => {
				const lines = quotedLines(patch, a, b);
				if (!lines) return;
				const against = { from: null, stamp: sha, against: sha };
				reviewNotes.begin(kept, { ...lines, ...against, path, base: null });
			},
			notes: [
				...here.map((one) => ({ key: one.id, at: one.range.end })),
				...(draft ? [{ key: DRAFT, at: draft.range.end }] : []),
			],
			renderNote: (note) => {
				if (note === DRAFT)
					return draft ? (
						<CommentBox agent={kept} draft={draft} comments={reviewNotes} />
					) : null;
				const comment = here.find((one) => one.id === note);
				return comment ? (
					<CommentNote agent={kept} comment={comment} comments={reviewNotes} />
				) : null;
			},
		};
	}, [kept, sha, path, patch, list, drafted]);
};

/** Your comments on a PR: the ones that go with a review of its head, and the older ones. */
export const useReviewNotes = (
	key: PullKey,
	sha: string
): { readonly now: readonly LineComment[]; readonly old: readonly LineComment[] } => {
	const kept = notesKey(key);
	const list = useStore(reviewNotes.store, (state) => commentsOf(state, kept));
	return useMemo(() => {
		const ordered = inOrder(list);
		return {
			now: ordered.filter((one) => one.stamp === sha),
			old: ordered.filter((one) => one.stamp !== sha),
		};
	}, [list, sha]);
};

/** A comment as a review sends it. */
export const reviewLine = ({ path, range, text }: LineComment): ReviewLine => ({
	path,
	start: range.start,
	end: range.end,
	body: text,
});
