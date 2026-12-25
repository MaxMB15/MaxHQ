// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What a PR's Summary says on every client: each reviewer's latest verdict,
// whether it merges cleanly, and what a merge or an approval came to.

import { t } from "../i18n";

import type { PullDetail, PullReview, ReviewAsk, ReviewVerdict } from "../bindings";

import type { PullActed } from "./act";
import { conflictReason } from "./merge";

/** Each verdict, in words. */
export const VERDICT: Record<ReviewVerdict, string> = {
	get approved() {
		return t("Approved");
	},
	get changes_requested() {
		return t("Asked for changes");
	},
	get commented() {
		return t("Commented");
	},
	get dismissed() {
		return t("Review dismissed");
	},
};

/**
 * Each reviewer's latest verdict, in the order they first reviewed. A
 * comment after a verdict leaves the verdict standing.
 */
export const latestVerdicts = (reviews: readonly PullReview[]): PullReview[] => {
	const latest = new Map<string, PullReview>();
	for (const review of reviews) {
		const who = review.author.toLowerCase();
		const before = latest.get(who);
		if (review.verdict === "commented" && before && before.verdict !== "commented") continue;
		latest.set(who, review);
	}
	return [...latest.values()];
};

/** Whether the PR merges cleanly, in words. */
export const mergeability = (pr: PullDetail): string | null => {
	const pull = pr.summary.pull;
	if (pull.state !== "open") return null;
	if (pull.mergeable === "conflicting") return conflictReason();
	if (pull.mergeable === "unknown")
		return pr.summary.key.forge === "gitlab"
			? t("GitLab is still checking for conflicts.")
			: t("GitHub is still checking for conflicts.");
	return t("No conflicts with {{base}}.", { base: pull.base });
};

/** What a review can say, in the order its form shows it. */
export const REVIEW_ASKS: readonly { readonly value: ReviewAsk; readonly label: string }[] = [
	{
		value: "comment",
		get label() {
			return t("Comment");
		},
	},
	{
		value: "approve",
		get label() {
			return t("Approve");
		},
	},
	{
		value: "request_changes",
		get label() {
			return t("Request changes");
		},
	},
];

/**
 * Why you, as `login`, can't say `ask` of the PR, or null when you can.
 * GitHub lets nobody judge their own. GitLab leaves that to each project.
 */
export const reviewBlocked = (pr: PullDetail, login: string, ask: ReviewAsk): string | null => {
	const { key, pull } = pr.summary;
	const yours = pull.author.toLowerCase() === login.toLowerCase();
	if (ask === "comment" || !yours || key.forge === "gitlab") return null;
	return ask === "approve"
		? t("GitHub doesn't let you approve your own PR.")
		: t("GitHub doesn't let you ask for changes on your own PR.");
};

/** What you did to a PR that a note says went through. */
export type Acted = "merge" | "approve" | "rerun" | "comment" | "review";

const ACTED: Record<Acted, () => string> = {
	merge: () => t("Merged."),
	approve: () => t("Approved."),
	rerun: () => t("Started again. It can take a moment to show here."),
	comment: () => t("Comment sent."),
	review: () => t("Review sent."),
};

/** What you did came to, as a note. */
export const actedNote = (
	act: Acted,
	acted: PullActed
): { readonly text: string; readonly error: boolean } =>
	acted.state === "refused"
		? { text: acted.reason, error: true }
		: { text: acted.state === "queued" ? t("Queued to merge.") : ACTED[act](), error: false };
