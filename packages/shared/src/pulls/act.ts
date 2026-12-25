// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Merging, approving, running checks again, having the forge merge by
// itself, commenting and reviewing, all as you. Each goes to the device
// holding your sign-in on the PR's forge with the head the viewer showed, so
// a push in between is refused instead of merged: your GitHub sign-in, or
// for a GitLab merge request a sign-in to its host that doesn't only read.
// Once a merge lands, each device running an agent linked to the PR is told
// to read the repository again now, so its agent settles without waiting
// for the next pass.

import { t } from "../i18n";

import type {
	MergeMethod,
	PullAction,
	PullDetail,
	PullKey,
	ReviewAsk,
	ReviewLine,
	Timestamp,
} from "../bindings";
import type { ActionResult, DataSource } from "../data/source";
import { pullHost } from "../forge/forges";
import { errorText } from "../timeline/store";
import type { ViewState } from "../view/replica";
import { type PullAct, type PullSignIn, pullSignIn, pullSignInReason } from "./devices";
import { devicesWithPull } from "./links";
import { reviewBlocked } from "./review";

/** What a merge or an approval came to, for the viewer to show. */
export type PullActed =
	| { readonly state: "done" }
	/** GitHub took the merge but the PR is still open, as in a merge queue. */
	| { readonly state: "queued" }
	| { readonly state: "refused"; readonly reason: string };

/** The PR a merge or an approval is for, at the head the viewer showed. */
export type PullAt = { readonly key: PullKey; readonly headSha: string };

/** Whether `login`'s latest verdict on the PR approves its current head. */
export const approvedByYou = (pr: PullDetail, login: string): boolean => {
	const yours = pr.reviews.filter(
		(review) =>
			review.verdict !== "commented" && review.author.toLowerCase() === login.toLowerCase()
	);
	const last = yours[yours.length - 1];
	return last?.verdict === "approved" && last.commit_sha === pr.summary.pull.head_sha;
};

/**
 * Why you can't approve the PR from here, or null when you can. `signIn`
 * is your sign-in on the PR's forge, as {@link pullSignIn} gives it. GitLab
 * leaves approving your own merge request to each project's settings, so
 * only GitHub's is refused here.
 */
export const approveUnavailableReason = (pr: PullDetail, signIn: PullSignIn): string | null => {
	const { key, pull } = pr.summary;
	const gitlab = key.forge === "gitlab";
	if (pull.state !== "open")
		return gitlab ? t("This MR isn't open anymore.") : t("This PR isn't open anymore.");
	if (signIn.state !== "ready") return pullSignInReason(key, signIn, "approve");
	const own = reviewBlocked(pr, signIn.login, "approve");
	if (own) return own;
	if (approvedByYou(pr, signIn.login)) return t("You already approved this commit.");
	return null;
};

/**
 * Why you can't act as yourself on the PR from here, or null when you can:
 * the GitHub sign-in's state for a GitHub PR, and for a merge request that
 * of the sign-ins to its host that don't only read.
 */
const actReason = (
	view: ViewState,
	now: Timestamp,
	key: PullKey,
	action: PullAct
): string | null => {
	const signIn = pullSignIn(view, now, key);
	return signIn.state === "ready" ? null : pullSignInReason(key, signIn, action);
};

/**
 * Sends `action` on the PR at `headSha`, naming its host and forge for a
 * PR on any host but github.com.
 */
const send = (
	source: Pick<DataSource, "pullAction">,
	key: PullKey,
	action: PullAction,
	headSha: string
): Promise<ActionResult> =>
	key.host
		? source.pullAction(key.repo, key.number, action, headSha, pullHost(key))
		: source.pullAction(key.repo, key.number, action, headSha);

/** A result the device refused, or one that didn't arrive, in words. */
const refusal = (result: ActionResult): PullActed | undefined => {
	if (result.status === "error") return { state: "refused", reason: errorText(result.error) };
	if (result.data.status === "refused") return { state: "refused", reason: result.data.reason };
	return undefined;
};

/**
 * Merges the PR as you with `method`. Once it's merged, and not only
 * queued, each device with an agent linked to it reads the repository
 * again now.
 */
export const mergePull = async (
	source: Pick<DataSource, "pullAction" | "pullsDue">,
	view: ViewState,
	now: Timestamp,
	pull: PullAt,
	method: MergeMethod
): Promise<PullActed> => {
	const reason = actReason(view, now, pull.key, "merge");
	if (reason) return { state: "refused", reason };
	const { repo, host } = pull.key;
	const result = await send(source, pull.key, { action: "merge", method }, pull.headSha);
	const refused = refusal(result);
	if (refused) return refused;
	if (result.status === "ok" && result.data.status === "pull_merged" && result.data.queued) {
		return { state: "queued" };
	}
	await Promise.all(
		devicesWithPull(view, pull.key).map((device) =>
			host ? source.pullsDue(device, repo, host) : source.pullsDue(device, repo)
		)
	);
	return { state: "done" };
};

/** Does `action` on the PR as you, once your sign-in can do `act`. */
const actOn = async (
	source: Pick<DataSource, "pullAction">,
	view: ViewState,
	now: Timestamp,
	pull: PullAt,
	act: PullAct,
	action: PullAction
): Promise<PullActed> => {
	const reason = actReason(view, now, pull.key, act);
	if (reason) return { state: "refused", reason };
	const result = await send(source, pull.key, action, pull.headSha);
	return refusal(result) ?? { state: "done" };
};

/** Approves the PR's head as you. */
export const approvePull = (
	source: Pick<DataSource, "pullAction">,
	view: ViewState,
	now: Timestamp,
	pull: PullAt
): Promise<PullActed> => actOn(source, view, now, pull, "approve", { action: "approve" });

/**
 * Runs the PR's failed checks again as you: the one whose rerun has the ID
 * `check`, or all that can with null.
 */
export const rerunChecks = (
	source: Pick<DataSource, "pullAction">,
	view: ViewState,
	now: Timestamp,
	pull: PullAt,
	check: string | null
): Promise<PullActed> => actOn(source, view, now, pull, "rerun", { action: "rerun", check });

/**
 * Has the PR's forge merge it with `method` by itself once what it asks for
 * is there, or stops that with null.
 */
export const setAutoMerge = (
	source: Pick<DataSource, "pullAction">,
	view: ViewState,
	now: Timestamp,
	pull: PullAt,
	method: MergeMethod | null
): Promise<PullActed> => actOn(source, view, now, pull, "merge", { action: "auto_merge", method });

/** Comments on the PR as you: a reply in `thread`, or on its conversation with null. */
export const commentOnPull = (
	source: Pick<DataSource, "pullAction">,
	view: ViewState,
	now: Timestamp,
	pull: PullAt,
	thread: string | null,
	body: string
): Promise<PullActed> =>
	actOn(source, view, now, pull, "review", { action: "comment", thread, body });

/** Marks a thread resolved as you, or opens it again. */
export const resolveThread = (
	source: Pick<DataSource, "pullAction">,
	view: ViewState,
	now: Timestamp,
	pull: PullAt,
	thread: string,
	resolved: boolean
): Promise<PullActed> =>
	actOn(source, view, now, pull, "review", { action: "resolve", thread, resolved });

/** A review to send. */
export type ReviewSent = {
	readonly verdict: ReviewAsk;
	readonly body: string;
	readonly lines: ReviewLine[];
};

/** Sends a review of the PR's head as you. */
export const reviewPull = (
	source: Pick<DataSource, "pullAction">,
	view: ViewState,
	now: Timestamp,
	pull: PullAt,
	{ verdict, body, lines }: ReviewSent
): Promise<PullActed> =>
	actOn(source, view, now, pull, "review", { action: "review", verdict, body, lines });
