// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What speaks against merging a PR that could merge: checks that failed or
// still run, and reviewers who asked for changes. A forge refuses such a
// merge only where the branch is protected, so Merge names them and asks
// first. Where only checks stand in the way and the forge can wait for
// them, Merge offers that instead. The same on every client.

import type { CheckState, MergeMethod, PullDetail } from "../bindings";
import { termsFor } from "../forge/terms";
import { formatList, formatNumber, t } from "../i18n";
import { checksLabel } from "./look";
import { MERGE_METHODS } from "./merge";
import { latestVerdicts } from "./review";

/** How many of the PR's checks stand like `state`, among those that weren't skipped. */
const counted = ({ checks }: PullDetail, state: CheckState) => {
	const ran = checks.filter((check) => check.state !== "skipped");
	const count = ran.filter((check) => check.state === state).length;
	return { count, countText: formatNumber(count), total: ran.length };
};

/**
 * How the PR's checks stand, such as "1 of 3 checks failing". One whose
 * checks aren't listed says it without the numbers.
 */
export const checksLine = (pr: PullDetail): string => {
	const { checks } = pr.summary.pull;
	if (checks === "failing" || checks === "pending") {
		const some = counted(pr, checks);
		if (some.count > 0)
			return checks === "failing"
				? t("{{countText}} of {{total}} checks failing", some)
				: t("{{countText}} of {{total}} checks still running", some);
	}
	return checksLabel(checks);
};

/** What the checks say against a merge, as sentences. */
const checksAgainst = (pr: PullDetail): string[] => {
	const { checks } = pr.summary.pull;
	if (checks === "unknown") return [t("MaxHQ can't tell how its checks stand.")];
	const failing = counted(pr, "failing");
	const pending = counted(pr, "pending");
	return [
		...(failing.count > 0
			? [t("{{countText}} of {{total}} checks are failing.", failing)]
			: checks === "failing"
				? [t("Checks are failing.")]
				: []),
		...(pending.count > 0
			? [t("{{countText}} of {{total}} checks are still running.", pending)]
			: checks === "pending"
				? [t("Checks are still running.")]
				: []),
	];
};

/** What the reviews say against a merge, as sentences. */
const reviewsAgainst = (pr: PullDetail): string[] => {
	const names = latestVerdicts(pr.reviews)
		.filter((review) => review.verdict === "changes_requested")
		.map((review) => review.author);
	if (names.length > 0) return [t("{{names}} asked for changes.", { names: formatList(names) })];
	return pr.summary.pull.review === "changes_requested"
		? [t("A reviewer asked for changes.")]
		: [];
};

/** What speaks against merging the PR, as sentences. Empty when nothing does. */
export const mergeConcerns = (pr: PullDetail): string[] => [
	...checksAgainst(pr),
	...reviewsAgainst(pr),
];

/** What the Merge button does for a PR as it stands. */
export type MergeOffer =
	/** Merges at once, since nothing speaks against it. */
	| { readonly kind: "merge" }
	/** Names what speaks against it and asks. */
	| {
			readonly kind: "ask";
			/** Why the forge can't wait for the checks in its place, or null when waiting isn't the question. */
			readonly cantWait: string | null;
	  }
	/** Has the forge merge it once its checks pass. */
	| { readonly kind: "wait" };

/**
 * What Merge does: with only checks in the way that failed or still run,
 * it has the forge wait for them where it can.
 */
export const mergeOffer = (pr: PullDetail): MergeOffer => {
	if (mergeConcerns(pr).length === 0) return { kind: "merge" };
	const { checks } = pr.summary.pull;
	const waits = (checks === "failing" || checks === "pending") && !reviewsAgainst(pr).length;
	const auto = pr.auto_merge?.state;
	if (!waits || !auto || auto === "on") return { kind: "ask", cantWait: null };
	if (auto === "off") return { kind: "wait" };
	return {
		kind: "ask",
		cantWait:
			auto === "not_allowed"
				? t(
						"This repository doesn't let a merge wait for its checks. Turn on Allow auto-merge in its settings on GitHub."
					)
				: t("{{forge}} doesn't require these checks here, so it can't wait for them.", {
						forge: termsFor(pr.summary.key).name,
					}),
	};
};

/** That a PR merges by itself, how and who said so, or null when it doesn't. */
export const autoMergeText = (pr: PullDetail): string | null => {
	const auto = pr.auto_merge;
	if (auto?.state !== "on") return null;
	const how = auto.method ? MERGE_METHODS[auto.method].title : null;
	const what = how
		? t("On, once its checks pass: {{method}}", { method: how })
		: t("On, once its checks pass");
	return auto.by ? t("{{what}}, set by {{login}}", { what, login: auto.by }) : what;
};

/**
 * What Merge asks: what speaks against it, then the PR, where it goes and
 * how, since a merge can't be undone. Its button is the method, as the
 * Merge button is.
 */
export const mergeQuestion = (
	pr: PullDetail,
	method: MergeMethod
): { readonly title: string; readonly detail: string; readonly action: string } => {
	const { key, pull } = pr.summary;
	const action = MERGE_METHODS[method].title;
	const number = formatNumber(key.number, { useGrouping: false });
	return {
		title:
			key.forge === "gitlab"
				? t("Merge MR !{{number}}?", { number })
				: t("Merge pull request #{{number}}?", { number }),
		detail: [
			...mergeConcerns(pr),
			t("{{method}}: {{title}}, into {{base}} in {{repo}}. You can't undo a merge.", {
				method: action,
				title: pull.title,
				base: pull.base,
				repo: key.repo,
			}),
		].join(" "),
		action,
	};
};
