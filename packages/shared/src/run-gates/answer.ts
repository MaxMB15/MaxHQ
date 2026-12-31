// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Approve and Reject for a run that waits on your review. The device that
// watches sends the answer to the forge as you, with your own sign-in
// there, so the buttons show only where its maxd answers and holds the
// sign-in, and only while the forge lets you review the run. On GitLab a
// manual job is run or left: GitLab can't turn one down, so Leave keeps it
// waiting there and takes it off MaxHQ. Approving names its risk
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
import { holdsSignInFor, runGateSettingsOf } from "./settings";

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
	/**
	 * Dismisses a gate from the bell, the badges and the notifications on
	 * every device, or puts it back. The run still waits.
	 */
	readonly dismissRunGate: (
		gate: RunGateId,
		dismissed: boolean
	) => Promise<Result<ActionOutcome>>;
};

/** The run gate calls, each one request over `ask`. */
export const runGateCalls = (ask: Ask): RunGateCalls => ({
	answerRunGate: (gate, answer, comment) =>
		ask({ kind: "answer_run_gate", gate, answer, comment }),
	dismissRunGate: (gate, dismissed) => ask({ kind: "dismiss_run_gate", gate, dismissed }),
});

/** The most characters a comment takes, as maxd keeps it. */
export const COMMENT_MAX = MAX_GATE_COMMENT;

/** Whether the maxd on `device` approves and rejects the runs it watches. */
export const takesGateAnswers = (view: ViewState, device: DeviceId): boolean =>
	(linkForDevice(view, device)?.protocol ?? 0) >= RUN_GATE_ANSWERS_SINCE;

/**
 * Whether Approve and Reject show on a gate's card: its device answers,
 * holds your sign-in on the gate's forge, and the forge lets you review
 * the run.
 */
export const answerable = (view: ViewState, gate: RunGate): boolean =>
	gate.you_may_review &&
	!gate.held_back &&
	takesGateAnswers(view, gate.device) &&
	holdsSignInFor(view, gate);

/**
 * Why a card the forge lets you review has no Approve and Reject, or null
 * when it has them or the forge doesn't let you review it, which the card
 * says itself.
 */
export const unanswerableNote = (view: ViewState, gate: RunGate): string | null => {
	if (!gate.you_may_review || gate.held_back) return null;
	const device = deviceName(view, gate.device);
	if (!takesGateAnswers(view, gate.device))
		return t("Update maxd on {{device}} to approve or reject here.", { device });
	if (holdsSignInFor(view, gate)) return null;
	return gate.forge === "gitlab"
		? t(
				"The sign-in to {{host}} on {{device}} only reads, so this opens on GitLab. Sign in there without Read only to answer here.",
				{ host: gate.host, device }
			)
		: t("Sign in to GitHub on {{device}} to approve or reject here.", { device });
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

/** The words of Approve, Reject and the step between, for one card. */
export type AnswerWords = {
	readonly approve: string;
	readonly reject: string;
	readonly approveAndStart: string;
	readonly rejectRun: string;
	readonly cancel: string;
	readonly sending: string;
	/** Whether the forge takes a comment with the answer. */
	readonly takesComment: boolean;
	readonly comment: string;
	readonly commentPlaceholder: string;
	readonly publicNote: string;
};

/**
 * The words of a card's buttons and its second step, in its forge's
 * terms: a GitLab manual job is run or left, and takes no comment.
 */
export const answerWords = (card: RunGateCard): AnswerWords => {
	if (card.kind === "manual_job")
		return {
			approve: t("Run"),
			reject: t("Leave"),
			approveAndStart: t("Run the job"),
			rejectRun: t("Leave it waiting"),
			cancel: WORDS.cancel,
			sending: WORDS.sending,
			takesComment: false,
			comment: "",
			commentPlaceholder: "",
			publicNote: "",
		};
	if (card.forge === "gitlab")
		return {
			approve: WORDS.approve,
			reject: WORDS.reject,
			approveAndStart: card.startsOnApprove ? WORDS.approveAndStart : WORDS.approve,
			rejectRun: t("Reject the deployment"),
			cancel: WORDS.cancel,
			sending: WORDS.sending,
			takesComment: true,
			comment: t("Comment for GitLab"),
			commentPlaceholder: t("Optional. GitLab keeps it with your approval."),
			publicNote: t("On a public project, anyone can read your approval and its comment."),
		};
	return {
		approve: WORDS.approve,
		reject: WORDS.reject,
		approveAndStart: WORDS.approveAndStart,
		rejectRun: WORDS.rejectRun,
		cancel: WORDS.cancel,
		sending: WORDS.sending,
		takesComment: true,
		comment: WORDS.comment,
		commentPlaceholder: WORDS.commentPlaceholder,
		publicNote: WORDS.publicNote,
	};
};

const WORDS = GATE_ANSWER_WORDS;

/** The step's heading, such as "Approve macos-signing for MaxHQ v0.1.12?". */
export const answerHeading = (card: RunGateCard, answer: GateAnswer): string => {
	if (card.kind === "manual_job")
		return answer === "approve"
			? t("Run {{job}} for {{what}}?", { job: card.environment, what: card.what })
			: t("Leave {{job}} for {{what}} waiting?", { job: card.environment, what: card.what });
	return answer === "approve"
		? t("Approve {{environment}} for {{what}}?", {
				environment: card.environment,
				what: card.what,
			})
		: t("Reject {{environment}} for {{what}}?", {
				environment: card.environment,
				what: card.what,
			});
};

/** What answering does, named before the buttons: approving's risk, or what rejecting stops. */
export const answerRisk = (card: RunGateCard, answer: GateAnswer): string => {
	const values = {
		jobs: card.jobsText,
		job: card.environment,
		environment: card.environment,
		what: card.what,
		sha: card.sha,
	};
	if (card.kind === "manual_job")
		return answer === "approve"
			? t(
					"Running starts {{job}} for {{what}} at {{sha}} now, with whatever secrets its environment holds. Run only a job you expect: check the ref and the commit.",
					values
				)
			: t(
					"GitLab can't turn down a manual job, so leaving it keeps {{job}} waiting there, where anyone who may run it still can. MaxHQ won't show it again.",
					values
				);
	if (card.forge === "gitlab")
		return answer === "approve"
			? card.startsOnApprove
				? t(
						"Approving lets {{jobs}} deploy to {{environment}} for {{what}} at {{sha}}, and MaxHQ starts it once GitLab has every approval it needs. Jobs in this environment can read its secrets and deploy with them. Approve only a pipeline you expect: check the ref and the commit.",
						values
					)
				: t(
						"Approving lets {{jobs}} deploy to {{environment}} for {{what}} at {{sha}} once GitLab has every approval it needs, and someone runs it. Jobs in this environment can read its secrets and deploy with them. Approve only a pipeline you expect: check the ref and the commit.",
						values
					)
			: t(
					"Rejecting stops the deployment to {{environment}}: its {{jobs}} won't run. A new pipeline can deploy again later.",
					values
				);
	return answer === "approve"
		? t(
				"Approving starts {{jobs}} in {{environment}} for {{what}} at {{sha}}. Jobs in this environment can read its secrets, such as signing keys, and run the workflow's steps with them. Approve only a run you expect: check the tag and the commit.",
				values
			)
		: t(
				"Rejecting fails the {{jobs}} that wait in {{environment}}, and nothing after them runs. You can re-run the failed jobs on GitHub later.",
				values
			);
};

/** How an answer went: whether the forge took it, and in words. */
export type AnswerResult = { readonly ok: boolean; readonly text: string };

/** What a gate's outcome says, about `gate` when it's known, in its forge's words. */
export const gateOutcomeText = (
	outcome: GateOutcome,
	gate?: Pick<RunGate, "forge" | "kind">
): AnswerResult => {
	if (gate?.forge === "gitlab") {
		const gitlab = gitlabOutcomeText(outcome, gate.kind === "manual_job");
		if (gitlab) return gitlab;
	}
	switch (outcome) {
		case "approved":
			return { ok: true, text: t("Approved. The jobs that waited start now.") };
		case "rejected":
			return { ok: true, text: t("Rejected. The jobs that waited fail.") };
		case "not_on_plan":
			return {
				ok: false,
				text: t(
					"GitLab's plan for this project has no deployment approvals, so this can't be approved."
				),
			};
		case "left":
			return {
				ok: true,
				text: t(
					"Left waiting. MaxHQ won't show this job again, and you can still run it on GitLab."
				),
			};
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

/** What GitLab's outcomes say that GitHub's don't, or null where they say the same. */
const gitlabOutcomeText = (outcome: GateOutcome, manual: boolean): AnswerResult | null => {
	switch (outcome) {
		case "approved":
			return manual
				? { ok: true, text: t("Running. The job starts now.") }
				: {
						ok: true,
						text: t(
							"Approved. The deployment runs once GitLab has every approval it needs."
						),
					};
		case "rejected":
			return { ok: true, text: t("Rejected. The deployment won't run.") };
		case "not_granted":
			return {
				ok: false,
				text: t(
					"Your GitLab sign-in can't do that: its token needs the api scope. Sign in again with a token or an application that has it."
				),
			};
		case "not_reviewer":
			return {
				ok: false,
				text: manual
					? t(
							"GitLab doesn't let you run this job. It takes the Developer role or more, and the right to deploy where it does."
						)
					: t(
							"GitLab doesn't let you approve this deployment. Its approval rules have to name you, and unless the project lets whoever started a pipeline approve it, someone else has to."
						),
			};
		case "already_answered":
			return {
				ok: false,
				text: t("Someone answered this first, on GitLab or from another device."),
			};
		case "gone":
			return { ok: false, text: t("This pipeline is gone.") };
		default:
			return null;
	}
};

/** How an answer went, from what the device said, about `gate` when it's known. */
export const answerResult = (
	result: ActionResult,
	gate?: Pick<RunGate, "forge" | "kind">
): AnswerResult => {
	if (result.status === "error") return { ok: false, text: errorText(result.error) };
	const outcome = result.data;
	if (outcome.status === "run_gate_answered") return gateOutcomeText(outcome.outcome, gate);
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
	/** The link that opens it there, such as "Open on GitHub". */
	readonly forgeLink: string;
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
		answered:
			review.gate.kind === "manual_job"
				? t("Run by {{by}} from {{where}}, {{ago}}", { by, where, ago })
				: approved
					? t("Approved by {{by}} from {{where}}, {{ago}}", { by, where, ago })
					: t("Rejected by {{by}} from {{where}}, {{ago}}", { by, where, ago }),
		approved,
		progress: progressText(review, now),
		state: review.progress?.state ?? null,
		ended: review.progress?.ended_at != null,
		jobs: shown.map((job) => ({ name: job.name, state: job.state })),
		moreJobs: Math.max(0, (review.progress?.job_count ?? 0) - shown.length),
		url: review.gate.run.url,
		forgeLink: review.gate.forge === "gitlab" ? t("Open on GitLab") : t("Open on GitHub"),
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
	calls: Pick<RunGateCalls, "answerRunGate">,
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
