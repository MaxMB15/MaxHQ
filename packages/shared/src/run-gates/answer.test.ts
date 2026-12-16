// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import {
	type ActionOutcome,
	type Entity,
	FORGE_GATES_SINCE,
	type Request,
	type RunGate,
	type RunReview,
} from "../bindings";
import type { Result } from "../data/request-source";
import type { ActionResult } from "../data/source";
import { pushTarget } from "../push/push";
import { device, entities, link, MIN, NOW } from "../test/build";
import { applySnapshot } from "../view/replica";

import {
	answerable,
	answerHeading,
	answerResult,
	answerRisk,
	answerWords,
	gateOutcomeText,
	commentToSend,
	COMMENT_MAX,
	openRunReviews,
	phonesBarredNote,
	rejectFromButton,
	runGateCalls,
	runReviewCard,
	unanswerableNote,
} from "./answer";
import { runGateCard } from "./gates";

const gate = (over: Partial<RunGate> = {}): RunGate => ({
	id: "g-1",
	device: "dev-srv",
	forge: "github",
	host: "github.com",
	repo: "octo/app",
	kind: "environment_review",
	environment: "macos-signing",
	run: {
		id: 42,
		attempt: 1,
		number: 58,
		workflow: "Release",
		path: ".github/workflows/release.yml",
		title: "chore(release): v0.1.12",
		sha: "4f1c2a9e0d",
		ref_name: "v0.1.12",
		event: "push",
		actor: "octo",
		url: "https://github.com/octo/app/actions/runs/42",
	},
	jobs: ["sign-macos", "sign-fleet"],
	job_count: 6,
	since: NOW - 10 * MIN,
	you_may_review: true,
	reviewers: ["octo"],
	url: "https://github.com/octo/app/actions/runs/42",
	...over,
});

const SIGNED_IN: Entity = {
	entity: "credential",
	id: "c-1",
	device: "dev-srv",
	kind: { type: "github_user", login: "octo" },
	stored_at: NOW - 60 * MIN,
	problem: null,
};

const viewOf = (extra: Entity[], protocol = 92) =>
	applySnapshot({
		seq: 1,
		entities: [
			...entities({
				devices: [device({ id: "dev-srv", name: "server" })],
				links: [link({ id: "srv", name: "server", device: "dev-srv", protocol })],
			}),
			...extra,
		],
	});

/** A deploy of group/app on gitlab.com, held for approval at production. */
const gitlabGate = (over: Partial<RunGate> = {}): RunGate =>
	gate({
		forge: "gitlab",
		host: "gitlab.com",
		repo: "group/app",
		environment: "production",
		run: { ...gate().run, workflow: "", path: null, number: 12 },
		...over,
	});

/** A sign-in to gitlab.com on the server. */
const gitlabSignIn = (readOnly: boolean, host = "gitlab.com"): Entity => ({
	entity: "credential",
	id: `c-${host}-${readOnly}`,
	device: "dev-srv",
	kind: {
		type: "gitlab_user",
		host,
		url: `https://${host}`,
		login: "octo",
		method: "token",
		read_only: readOnly,
		client_id: null,
		custom_ca: false,
		version: null,
		expires_at: null,
	},
	stored_at: NOW - 60 * MIN,
	problem: null,
});

describe("answering a GitLab gate", () => {
	it("needs a sign-in to its host that doesn't only read", () => {
		const held = gitlabGate();
		expect(answerable(viewOf([gitlabSignIn(false)], FORGE_GATES_SINCE), held)).toBe(true);
		expect(answerable(viewOf([SIGNED_IN], FORGE_GATES_SINCE), held)).toBe(false);
		expect(
			answerable(
				viewOf([gitlabSignIn(false, "gitlab.example.test")], FORGE_GATES_SINCE),
				held
			)
		).toBe(false);
		const readOnly = viewOf([gitlabSignIn(true)], FORGE_GATES_SINCE);
		expect(answerable(readOnly, held)).toBe(false);
		expect(unanswerableNote(readOnly, held)).toMatch(/only reads, so this opens on GitLab/);
		// Held back, it says why on the card instead.
		expect(
			answerable(
				viewOf([gitlabSignIn(false)], FORGE_GATES_SINCE),
				gitlabGate({ held_back: "no_plan" })
			)
		).toBe(false);
		expect(unanswerableNote(readOnly, gitlabGate({ held_back: "no_plan" }))).toBeNull();
	});

	it("words a deployment and a manual job in GitLab's terms", () => {
		const view = viewOf([gitlabSignIn(false)], FORGE_GATES_SINCE);
		const deploy = runGateCard(view, gitlabGate(), NOW);
		const words = answerWords(deploy);
		expect(words.comment).toBe("Comment for GitLab");
		expect(words.approveAndStart).toBe("Approve and start");
		expect(words.takesComment).toBe(true);
		expect(answerRisk(deploy, "approve")).toMatch(
			/MaxHQ starts it once GitLab has every approval/
		);
		expect(answerRisk(deploy, "reject")).toMatch(
			/^Rejecting stops the deployment to production/
		);

		const manual = runGateCard(
			view,
			gitlabGate({ kind: "manual_job", environment: "deploy-staging", job_count: 1 }),
			NOW
		);
		const manualWords = answerWords(manual);
		expect([manualWords.approve, manualWords.reject]).toEqual(["Run", "Leave"]);
		expect(manualWords.takesComment).toBe(false);
		expect(answerHeading(manual, "reject")).toBe(
			"Leave deploy-staging for app v0.1.12 waiting?"
		);
		expect(answerRisk(manual, "reject")).toMatch(/^GitLab can't turn down a manual job/);
	});

	it("says what came of it in GitLab's words", () => {
		const deploy = gitlabGate();
		const manual = gitlabGate({ kind: "manual_job" });
		expect(gateOutcomeText("approved", deploy).text).toMatch(/^Approved. The deployment runs/);
		expect(gateOutcomeText("approved", manual).text).toBe("Running. The job starts now.");
		expect(gateOutcomeText("left", manual)).toEqual({
			ok: true,
			text: "Left waiting. MaxHQ won't show this job again, and you can still run it on GitLab.",
		});
		expect(gateOutcomeText("not_on_plan", deploy).ok).toBe(false);
		expect(gateOutcomeText("not_granted", deploy).text).toMatch(/needs the api scope/);
		// GitHub's words stay GitHub's.
		expect(gateOutcomeText("approved", gate()).text).toBe(
			"Approved. The jobs that waited start now."
		);
	});
});

const review = (over: Partial<RunReview> = {}): RunReview => ({
	id: "g-1",
	device: "dev-srv",
	gate: gate(),
	answer: "approve",
	by: "octo",
	phone: null,
	at: NOW - 2 * MIN,
	progress: {
		state: "running",
		jobs: [
			{ name: "sign-macos", state: "succeeded" },
			{ name: "sign-fleet", state: "running" },
			{ name: "publish", state: "queued" },
		],
		job_count: 3,
		ended_at: null,
	},
	...over,
});

const ok = (data: ActionOutcome): ActionResult => ({ status: "ok", data });

describe("who may answer a gate", () => {
	it("offers Approve and Reject only where the device answers and holds your sign-in", () => {
		expect(answerable(viewOf([SIGNED_IN]), gate())).toBe(true);
		expect(unanswerableNote(viewOf([SIGNED_IN]), gate())).toBeNull();

		const old = viewOf([SIGNED_IN], 91);
		expect(answerable(old, gate())).toBe(false);
		expect(unanswerableNote(old, gate())).toBe(
			"Update maxd on server to approve or reject here."
		);

		const signedOut = viewOf([]);
		expect(answerable(signedOut, gate())).toBe(false);
		expect(unanswerableNote(signedOut, gate())).toBe(
			"Sign in to GitHub on server to approve or reject here."
		);

		// GitHub not letting you review is the card's own note.
		const notYou = gate({ you_may_review: false });
		expect(answerable(viewOf([SIGNED_IN]), notYou)).toBe(false);
		expect(unanswerableNote(viewOf([SIGNED_IN]), notYou)).toBeNull();
	});

	it("says when the watching device's settings keep phones from approving", () => {
		expect(phonesBarredNote(viewOf([SIGNED_IN]), gate())).toBeNull();
		const barred = viewOf([
			SIGNED_IN,
			{
				entity: "device_settings",
				device: "dev-srv",
				...(viewOf([]).tables.device_settings.get("dev-srv") ?? {}),
				run_gates: { every_seconds: 60, phones_approve: false },
			} as Entity,
		]);
		expect(phonesBarredNote(barred, gate())).toBe(
			"Settings on server keep phones from approving runs. Reject still works from here."
		);
	});
});

describe("what answering says", () => {
	it("names what approving starts and what rejecting stops", () => {
		const card = runGateCard(viewOf([]), gate(), NOW);
		expect(answerRisk(card, "approve")).toBe(
			"Approving starts 6 jobs in macos-signing for app v0.1.12 at 4f1c2a9. Jobs in this environment can read its secrets, such as signing keys, and run the workflow's steps with them. Approve only a run you expect: check the tag and the commit."
		);
		expect(answerRisk(card, "reject")).toBe(
			"Rejecting fails the 6 jobs that wait in macos-signing, and nothing after them runs. You can re-run the failed jobs on GitHub later."
		);
	});

	it("says how an answer went, plainly when GitHub didn't take it", () => {
		const said = (outcome: Parameters<typeof ok>[0]) => answerResult(ok(outcome));
		expect(said({ status: "run_gate_answered", outcome: "approved" }).ok).toBe(true);
		expect(said({ status: "run_gate_answered", outcome: "rejected" }).ok).toBe(true);
		for (const [outcome, words] of [
			["not_granted", "Deployments"],
			["not_reviewer", "doesn't let you review"],
			["already_answered", "Someone answered this run first"],
			["gone", "newer attempt"],
			["unknown", "Update MaxHQ"],
		] as const) {
			const result = said({ status: "run_gate_answered", outcome });
			expect(result.ok).toBe(false);
			expect(result.text).toContain(words);
		}
		expect(said({ status: "refused", reason: "This device couldn't reach GitHub" })).toEqual({
			ok: false,
			text: "This device couldn't reach GitHub.",
		});
		expect(
			answerResult({ status: "error", error: { kind: "failed", message: "Too old." } }).ok
		).toBe(false);
	});

	it("trims a comment and keeps it within what maxd takes", () => {
		expect(commentToSend("  Ship it \n")).toBe("Ship it");
		expect(commentToSend("")).toBe("");
		expect([...commentToSend("a".repeat(COMMENT_MAX + 10))]).toHaveLength(COMMENT_MAX);
	});
});

describe("a review in the gate's place", () => {
	it("says who answered, from where and when, and how the run stands", () => {
		const view = viewOf([{ entity: "run_review", ...review() }]);
		expect(openRunReviews(view).map((each) => each.id)).toEqual(["g-1"]);
		const card = runReviewCard(view, review(), NOW);
		expect(card.title).toBe("app v0.1.12 for macos-signing");
		expect(card.answered).toBe("Approved by octo from MaxHQ, 2 min ago");
		expect(card.progress).toBe("Running: 1 of 3 jobs done");
		expect(card.jobs.map((job) => job.state)).toEqual(["succeeded", "running", "queued"]);
		expect(card.ended).toBe(false);
	});

	it("names the phone that answered", () => {
		const phone: Entity = {
			entity: "phone",
			id: "p-1",
			device: "dev-srv",
			name: "Work iPhone",
			ssh_public: "",
			push_public: "",
			paired_at: NOW - 60 * MIN,
			push: [],
		};
		const rejected = review({ answer: "reject", phone: "p-1" });
		const card = runReviewCard(viewOf([phone]), rejected, NOW);
		expect(card.answered).toBe("Rejected by octo from Work iPhone, 2 min ago");
		expect(card.approved).toBe(false);
	});

	it("says how a run ended, naming the jobs that failed", () => {
		const view = viewOf([]);
		const ended = (state: "succeeded" | "failed") =>
			runReviewCard(
				view,
				review({
					progress: {
						state,
						jobs: [
							{ name: "sign-macos", state: "succeeded" },
							{ name: "publish", state: state === "failed" ? "failed" : "succeeded" },
						],
						job_count: 2,
						ended_at: NOW - 5 * MIN,
					},
				}),
				NOW
			);
		expect(ended("succeeded").progress).toBe("Succeeded 5 min ago");
		expect(ended("failed").progress).toBe("Failed 5 min ago: publish");
		expect(ended("failed").ended).toBe(true);
		expect(runReviewCard(view, review({ progress: null }), NOW).progress).toBe(
			"Checking the run…"
		);
	});
});

describe("Reject from a push", () => {
	const target = pushTarget({ aps: { "thread-id": "run-gate:g-1" } })!;

	it("rejects with no comment, and asks again until the device is there", async () => {
		const sent: [string, string, string][] = [];
		let tries = 0;
		const outcome = await rejectFromButton(
			target,
			{
				answerRunGate: async (gate, answer, comment) => {
					sent.push([gate, answer, comment]);
					tries += 1;
					return tries < 2
						? { status: "error", error: { kind: "not_connected", device: "server" } }
						: ok({ status: "run_gate_answered", outcome: "rejected" });
				},
			},
			5_000,
			async () => {}
		);
		expect(outcome).toEqual({ outcome: "sent" });
		expect(sent).toEqual([
			["g-1", "reject", ""],
			["g-1", "reject", ""],
		]);
	});

	it("says why GitHub didn't take it, and ignores a push about anything else", async () => {
		const refused = await rejectFromButton(target, {
			answerRunGate: async () => ok({ status: "run_gate_answered", outcome: "not_granted" }),
		});
		expect(refused.outcome).toBe("refused");
		const other = pushTarget({ aps: { "thread-id": "agent-1" } })!;
		expect(
			await rejectFromButton(other, {
				answerRunGate: async () => ok({ status: "run_gate_answered", outcome: "rejected" }),
			})
		).toEqual({ outcome: "unreached" });
	});

	it("goes as one request", async () => {
		const asked: Request[] = [];
		const calls = runGateCalls(async (request) => {
			asked.push(request);
			return { status: "ok", data: { status: "done" } } as Result<never>;
		});
		await calls.answerRunGate("g-1", "approve", "Ship it");
		expect(asked).toEqual([
			{ kind: "answer_run_gate", gate: "g-1", answer: "approve", comment: "Ship it" },
		]);
	});
});
