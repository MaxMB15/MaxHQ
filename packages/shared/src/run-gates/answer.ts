// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Approve and Reject for a run that waits on your review. The device that
// watches sends the answer to GitHub as you, with your own sign-in there,
// so the buttons show only where its maxd answers and holds the sign-in,
// and only while GitHub lets you review the run. Approving names its risk
// first: the jobs it starts can read the environment's secrets. A phone
// may reject; it approves only where the Mac lets it do everything and the
// watching device's settings let phones approve. The comment is empty
// unless you type one, and on a public repository anyone can read it.
//
// Once GitHub takes the answer, the device publishes a review in the
// gate's place, which follows the run until it ends and a while after:
// who answered, from where and when, and how the run and its jobs stand.

import { t } from "../i18n";

import {
	type ActionOutcome,
	type DeviceId,
	type GateAnswer,
	type GateOutcome,
	MAX_GATE_COMMENT,
	RUN_GATE_ANSWERS_SINCE,
	type RunGate,
	type RunGateId,
	type RunReview,
	type RunState,
	type Timestamp,
} from "../bindings";
import type { Ask, Result } from "../data/request-source";
import type { ActionResult } from "../data/source";
import { answerFromButton, type PushTarget, runGateOf } from "../push/push";
import { formatAgo, sentence } from "../status/format";
import { errorText } from "../timeline/store";
import { all, type ViewState } from "../view/replica";
import { deviceName, linkForDevice } from "../view/select";
import { gateProject, runGateCard, type RunGateCard } from "./gates";
import { holdsGithubSignIn, runGateSettingsOf } from "./settings";

/** The run gate calls of a data source. */
export type RunGateCalls = {
	/**
	 * Approves or rejects a gate as you, on the device that published it,
	 * with `comment`, which may be empty.
	 */
	readonly answerRunGate: (
		gate: RunGateId,
		answer: GateAnswer,
		comment: string
	) => Promise<Result<ActionOutcome>>;
};

/** The run gate calls, each one request over `ask`. */
export const runGateCalls = (ask: Ask): RunGateCalls => ({
	answerRunGate: (gate, answer, comment) =>
		ask({ kind: "answer_run_gate", gate, answer, comment }),
});

/** The most characters a comment takes, as maxd keeps it. */
export const COMMENT_MAX = MAX_GATE_COMMENT;

/** Whether the maxd on `device` approves and rejects the runs it watches. */
export const takesGateAnswers = (view: ViewState, device: DeviceId): boolean =>
	(linkForDevice(view, device)?.protocol ?? 0) >= RUN_GATE_ANSWERS_SINCE;

/**
 * Whether Approve and Reject show on a gate's card: its device answers,
 * holds your GitHub sign-in, and GitHub lets you review the run.
 */
export const answerable = (view: ViewState, gate: RunGate): boolean =>
	gate.you_may_review &&
	takesGateAnswers(view, gate.device) &&
	holdsGithubSignIn(view, gate.device);

/**
 * Why a card GitHub lets you review has no Approve and Reject, or null
 * when it has them or GitHub doesn't let you review it, which the card
 * says itself.
 */
export const unanswerableNote = (view: ViewState, gate: RunGate): string | null => {
	if (!gate.you_may_review) return null;
	const device = deviceName(view, gate.device);
	if (!takesGateAnswers(view, gate.device))
		return t("Update maxd on {{device}} to approve or reject here.", { device });
	if (!holdsGithubSignIn(view, gate.device))
		return t("Sign in to GitHub on {{device}} to approve or reject here.", { device });
	return null;
};

/**
 * Why a phone that may do everything on the gate's device still can't
 * approve it: that device's settings keep phones from approving. Null when
 * they don't. Reject works regardless.
 */
export const phonesBarredNote = (view: ViewState, gate: RunGate): string | null =>
	runGateSettingsOf(view, gate.device).phones_approve
		? null
		: t(
				"Settings on {{device}} keep phones from approving runs. Reject still works from here.",
				{ device: deviceName(view, gate.device) }
			);

/** The words of Approve, Reject and the step between. */
export const GATE_ANSWER_WORDS = {
	get approve() {
		return t("Approve");
	},
	get reject() {
		return t("Reject");
	},
	get approveAndStart() {
		return t("Approve and start");
	},
	get rejectRun() {
		return t("Reject the run");
	},
	get cancel() {
		return t("Cancel");
	},
	get comment() {
		return t("Comment for GitHub");
	},
	get commentPlaceholder() {
		return t("Optional. GitHub keeps it with your review.");
	},
	get publicNote() {
		return t("On a public repository, anyone can read your review and its comment.");
	},
	get sending() {
		return t("Sending…");
	},
};

/** The step's heading, such as "Approve macos-signing for MaxHQ v0.1.12?". */
export const answerHeading = (card: RunGateCard, answer: GateAnswer): string =>
	answer === "approve"
		? t("Approve {{environment}} for {{what}}?", {
				environment: card.environment,
				what: card.what,
			})
		: t("Reject {{environment}} for {{what}}?", {
				environment: card.environment,
				what: card.what,
			});

/** What answering does, named before the buttons: approving's risk, or what rejecting stops. */
export const answerRisk = (card: RunGateCard, answer: GateAnswer): string =>
	answer === "approve"
		? t(
				"Approving starts {{jobs}} in {{environment}} for {{what}} at {{sha}}. Jobs in this environment can read its secrets, such as signing keys, and run the workflow's steps with them. Approve only a run you expect: check the tag and the commit.",
				{
					jobs: card.jobsText,
					environment: card.environment,
					what: card.what,
					sha: card.sha,
				}
			)
		: t(
				"Rejecting fails the {{jobs}} that wait in {{environment}}, and nothing after them runs. You can re-run the failed jobs on GitHub later.",
				{ jobs: card.jobsText, environment: card.environment }
			);

/** How an answer went: whether GitHub took it, and in words. */
export type AnswerResult = { readonly ok: boolean; readonly text: string };

/** What a gate's outcome says. */
export const gateOutcomeText = (outcome: GateOutcome): AnswerResult => {
	switch (outcome) {
		case "approved":
			return { ok: true, text: t("Approved. The jobs that waited start now.") };
		case "rejected":
			return { ok: true, text: t("Rejected. The jobs that waited fail.") };
		case "not_granted":
			return {
				ok: false,
				text: t(
					"The GitHub App can't review deployments yet. On the App's GitHub page, open Permissions & events, set Deployments to \"Read and write\" and save. Then accept the change under Settings, Applications, Installed GitHub Apps, Configure."
				),
			};
		case "not_reviewer":
			return {
				ok: false,
				text: t(
					"GitHub doesn't let you review this run. The environment has to name you as a reviewer, and if it prevents self-review, someone else has to."
				),
			};
		case "already_answered":
			return {
				ok: false,
				text: t("Someone answered this run first, on GitHub or from another device."),
			};
		case "gone":
			return { ok: false, text: t("This run is gone, or a newer attempt took its place.") };
		default:
			return { ok: false, text: t("Update MaxHQ to see what came of the answer.") };
	}
};

/** How an answer went, from what the device said. */
export const answerResult = (result: ActionResult): AnswerResult => {
	if (result.status === "error") return { ok: false, text: errorText(result.error) };
	const outcome = result.data;
	if (outcome.status === "run_gate_answered") return gateOutcomeText(outcome.outcome);
	if (outcome.status === "refused") return { ok: false, text: `${sentence(outcome.reason)}.` };
	return { ok: true, text: t("Sent.") };
};

/** A comment as it goes to GitHub: trimmed, and at most COMMENT_MAX characters. */
export const commentToSend = (typed: string): string =>
	[...typed.trim()].slice(0, COMMENT_MAX).join("");

// Reviews.

/** The reviews that stand in for the gates you answered, oldest first. */
export const openRunReviews = (view: ViewState): RunReview[] =>
	all(view, "run_review").sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));

/** One job on a review's card. */
export type ReviewJob = { readonly name: string; readonly state: RunState };

/** How many jobs a review's card names before it counts the rest. */
export const REVIEW_JOBS_SHOWN = 8;

/** What a review's card says, laid out. */
export type RunReviewCard = {
	readonly id: RunGateId;
	readonly device: DeviceId;
	/** Such as "MaxHQ v0.1.12 for macos-signing". */
	readonly title: string;
	/** The project or repository, as the gate's card says it. */
	readonly place: string;
	/** Who answered, how, from where and when, such as "Approved by octo from MaxHQ, 2 min ago". */
	readonly answered: string;
	/** Whether you approved it. */
	readonly approved: boolean;
	/** How the run stands, in words. */
	readonly progress: string;
	/** How the run stands, none before it was read. */
	readonly state: RunState | null;
	/** Whether the run ended. */
	readonly ended: boolean;
	/** The jobs it names, at most REVIEW_JOBS_SHOWN. */
	readonly jobs: readonly ReviewJob[];
	/** How many jobs past those it names. */
	readonly moreJobs: number;
	/** The run on the forge. */
	readonly url: string;
};

/** Where a review was given: the phone's name, or MaxHQ for the app. */
const fromWhere = (view: ViewState, review: RunReview): string => {
	const phone = review.phone
		? all(view, "phone").find((each) => each.id === review.phone)?.name
		: undefined;
	return phone ?? (review.phone ? t("a phone") : "MaxHQ");
};

const ENDED: readonly RunState[] = ["succeeded", "failed", "canceled", "skipped"];

/** How a run stands, in words, with when it ended where it did. */
const progressText = (review: RunReview, now: Timestamp): string => {
	const { progress } = review;
	if (!progress) return t("Checking the run…");
	const ago = formatAgo(progress.ended_at ?? now, now);
	const done = progress.jobs.filter((job) => ENDED.includes(job.state)).length;
	switch (progress.state) {
		case "queued":
			return t("Queued");
		case "running":
			return t("Running: {{done, number}} of {{count, number}} jobs done", {
				done,
				count: progress.job_count,
			});
		case "waiting":
			return t("Waiting for another review or a timer");
		case "succeeded":
			return t("Succeeded {{ago}}", { ago });
		case "failed": {
			const failed = progress.jobs
				.filter((job) => job.state === "failed")
				.map((job) => job.name);
			return failed.length > 0
				? t("Failed {{ago}}: {{jobs}}", { ago, jobs: failed.join(", ") })
				: t("Failed {{ago}}", { ago });
		}
		case "canceled":
			return t("Canceled {{ago}}", { ago });
		case "skipped":
			return t("Skipped {{ago}}", { ago });
		default:
			return t("Update MaxHQ to see how the run stands.");
	}
};

/** A review's card, as it reads at `now`. */
export const runReviewCard = (
	view: ViewState,
	review: RunReview,
	now: Timestamp
): RunReviewCard => {
	const card = runGateCard(view, review.gate, now);
	const by = review.by;
	const where = fromWhere(view, review);
	const ago = formatAgo(review.at, now);
	const approved = review.answer === "approve";
	const jobs = review.progress?.jobs ?? [];
	const shown = jobs.slice(0, REVIEW_JOBS_SHOWN);
	const project = gateProject(view, review.gate)?.name ?? null;
	return {
		id: review.id,
		device: review.device,
		title: t("{{what}} for {{environment}}", {
			what: card.what,
			environment: card.environment,
		}),
		place: project ? `${project} · ${card.repo}` : card.repo,
		answered: approved
			? t("Approved by {{by}} from {{where}}, {{ago}}", { by, where, ago })
			: t("Rejected by {{by}} from {{where}}, {{ago}}", { by, where, ago }),
		approved,
		progress: progressText(review, now),
		state: review.progress?.state ?? null,
		ended: review.progress?.ended_at != null,
		jobs: shown.map((job) => ({ name: job.name, state: job.state })),
		moreJobs: Math.max(0, (review.progress?.job_count ?? 0) - shown.length),
		url: review.gate.run.url,
	};
};

// The push's Reject button.

/** The Reject button on a push about a run that waits, as the phone's category names it. */
export const RUN_GATE_REJECT_ACTION = "run-gate-reject";

/** How Reject from a push went. */
export type RejectOutcome =
	| { readonly outcome: "sent" }
	| { readonly outcome: "unreached" }
	| { readonly outcome: "refused"; readonly reason: string };

/**
 * Rejects the run a push is about from its button, with no comment,
 * trying again while the device isn't connected or its view isn't in yet.
 * One GitHub didn't take says why, so the phone can leave a note.
 */
export const rejectFromButton = async (
	target: PushTarget,
	calls: RunGateCalls,
	patience?: number,
	wait?: (ms: number) => Promise<void>
): Promise<RejectOutcome> => {
	const gate = runGateOf(target);
	if (gate === null) return { outcome: "unreached" };
	const seen: { result?: ActionResult } = {};
	const outcome = await answerFromButton(
		async () => {
			const result = await calls.answerRunGate(gate, "reject", "");
			seen.result = result;
			return result;
		},
		patience,
		wait
	);
	if (outcome === "unreached" || !seen.result) return { outcome: "unreached" };
	const said = answerResult(seen.result);
	return said.ok ? { outcome: "sent" } : { outcome: "refused", reason: said.text };
};
