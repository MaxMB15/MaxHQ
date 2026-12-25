// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it, vi } from "vitest";

import type { Entity, PullReview } from "../bindings";
import type { ActionResult, DataSource } from "../data/source";
import { agent, device, entities, link, NOW, workspace } from "../test/build";
import { detail, githubUser, gitlabUser, pullLink, REPO } from "../test/pulls";
import { applySnapshot } from "../view/replica";

import {
	approvedByYou,
	approvePull,
	approveUnavailableReason,
	commentOnPull,
	mergePull,
	rerunChecks,
	resolveThread,
	reviewPull,
	setAutoMerge,
} from "./act";
import type { GithubSignIn } from "./devices";

const OK = (data: ActionResult & { status: "ok" }): ActionResult => data;
const DONE: ActionResult = { status: "ok", data: { status: "done" } };

const viewWith = (extra: Entity[]) =>
	applySnapshot({
		seq: 1,
		entities: [
			...entities({
				devices: [
					device({ id: "dev-mac", name: "Mac" }),
					device({ id: "dev-box", name: "box" }),
				],
				links: [link({ id: "mac", name: "Mac" }), link({ id: "box", name: "box" })],
				workspaces: [
					workspace({ id: "w-mac", device: "dev-mac" }),
					workspace({ id: "w-box", device: "dev-box" }),
				],
				agents: [
					agent({ id: "a1", workspace: "w-mac", pulls: [pullLink(7)] }),
					agent({ id: "a2", workspace: "w-box", pulls: [pullLink(7, "branch")] }),
					agent({ id: "a3", workspace: "w-box", pulls: [pullLink(7, "dismissed")] }),
				],
			}),
			...extra,
		],
	});

const SIGNED_IN = viewWith([githubUser("dev-mac")]);
const AT = { key: { repo: REPO, number: 7 }, headSha: "abc123" };

const source = (answer: ActionResult) => ({
	pullAction: vi.fn<DataSource["pullAction"]>(async () => answer),
	pullsDue: vi.fn<DataSource["pullsDue"]>(async () => DONE),
});

const review = (author: string, verdict: PullReview["verdict"], sha = "abc123"): PullReview => ({
	author,
	verdict,
	commit_sha: sha,
	at: NOW,
});

describe("mergePull", () => {
	it("merges at the head shown, then has each linked agent's device read again", async () => {
		const s = source(OK({ status: "ok", data: { status: "pull_merged", queued: false } }));
		expect(await mergePull(s, SIGNED_IN, NOW, AT, "squash")).toEqual({ state: "done" });
		expect(s.pullAction).toHaveBeenCalledExactlyOnceWith(
			REPO,
			7,
			{ action: "merge", method: "squash" },
			"abc123"
		);
		expect(s.pullsDue.mock.calls.map(([device]) => device).sort()).toEqual([
			"dev-box",
			"dev-mac",
		]);
		expect(s.pullsDue).toHaveBeenCalledWith("dev-mac", REPO);
	});

	it("says queued, and tells no device, when the PR is still open", async () => {
		const s = source(OK({ status: "ok", data: { status: "pull_merged", queued: true } }));
		expect(await mergePull(s, SIGNED_IN, NOW, AT, "merge")).toEqual({ state: "queued" });
		expect(s.pullsDue).not.toHaveBeenCalled();
	});

	it("gives the refusal's reason", async () => {
		const s = source(
			OK({ status: "ok", data: { status: "refused", reason: "The PR changed." } })
		);
		expect(await mergePull(s, SIGNED_IN, NOW, AT, "merge")).toEqual({
			state: "refused",
			reason: "The PR changed.",
		});
		expect(s.pullsDue).not.toHaveBeenCalled();
	});

	it("gives an error in words", async () => {
		const s = source({ status: "error", error: { kind: "failed", message: "No route." } });
		expect(await mergePull(s, SIGNED_IN, NOW, AT, "merge")).toEqual({
			state: "refused",
			reason: "No route.",
		});
	});

	it("sends nothing without a sign-in", async () => {
		const s = source(DONE);
		expect(await mergePull(s, viewWith([]), NOW, AT, "merge")).toEqual({
			state: "refused",
			reason: "Sign in to GitHub in Settings to merge here.",
		});
		expect(s.pullAction).not.toHaveBeenCalled();
	});
});

describe("on GitLab", () => {
	const MR = {
		key: { repo: "group/app", number: 4, host: "gitlab.com", forge: "gitlab" as const },
		headSha: "abc123",
	};

	it("merges through a sign-in to the host that doesn't only read, naming the host", async () => {
		const s = source(OK({ status: "ok", data: { status: "pull_merged", queued: false } }));
		const signed = viewWith([gitlabUser("dev-box", "gitlab.com")]);
		expect(await mergePull(s, signed, NOW, MR, "squash")).toEqual({ state: "done" });
		expect(s.pullAction).toHaveBeenCalledExactlyOnceWith(
			"group/app",
			4,
			{ action: "merge", method: "squash" },
			"abc123",
			{ host: "gitlab.com", forge: "gitlab" }
		);
		const approve = source(DONE);
		expect(await approvePull(approve, signed, NOW, MR)).toEqual({ state: "done" });
		expect(approve.pullAction.mock.calls[0]?.[4]).toEqual({
			host: "gitlab.com",
			forge: "gitlab",
		});
	});

	it("sends nothing with no sign-in to the host or one that only reads", async () => {
		for (const view of [
			viewWith([githubUser("dev-mac")]),
			viewWith([gitlabUser("dev-box", "gitlab.example.com")]),
		]) {
			const s = source(DONE);
			expect(await mergePull(s, view, NOW, MR, "merge")).toEqual({
				state: "refused",
				reason: "Sign in to gitlab.com in Settings to merge and approve here.",
			});
			expect(s.pullAction).not.toHaveBeenCalled();
		}
		const reads = source(DONE);
		const readOnly = viewWith([gitlabUser("dev-box", "gitlab.com", { read_only: true })]);
		expect(await approvePull(reads, readOnly, NOW, MR)).toEqual({
			state: "refused",
			reason: "Your sign-in to gitlab.com only reads. Sign in again without Read only to merge and approve here.",
		});
		expect(reads.pullAction).not.toHaveBeenCalled();
	});

	it("says the sign-in's device is offline rather than sending to it", async () => {
		const s = source(DONE);
		const away = viewWith([gitlabUser("dev-gone", "gitlab.com")]);
		expect(await mergePull(s, away, NOW, MR, "merge")).toEqual({
			state: "refused",
			reason: "Merging needs Unknown device, which is offline.",
		});
		expect(s.pullAction).not.toHaveBeenCalled();
	});

	it("words a merge request's reasons as GitLab's and lets GitLab decide on your own", () => {
		const ready: GithubSignIn = {
			state: "ready",
			device: "dev-mac",
			name: "Mac",
			login: "you",
		};
		const mr = (over: Parameters<typeof detail>[1] = {}) => {
			const pr = detail(4, over);
			return { ...pr, summary: { ...pr.summary, key: MR.key } };
		};
		expect(approveUnavailableReason(mr({ state: "merged" }), ready)).toBe(
			"This MR isn't open anymore."
		);
		expect(approveUnavailableReason(mr({ author: "you" }), ready)).toBeNull();
		expect(approveUnavailableReason(mr(), { state: "none" })).toBe(
			"Sign in to gitlab.com in Settings to merge and approve here."
		);
		expect(approveUnavailableReason(mr(), { state: "read_only" })).toBe(
			"Your sign-in to gitlab.com only reads. Sign in again without Read only to merge and approve here."
		);
	});
});

describe("approvePull", () => {
	it("approves the head shown", async () => {
		const s = source(DONE);
		expect(await approvePull(s, SIGNED_IN, NOW, AT)).toEqual({ state: "done" });
		expect(s.pullAction).toHaveBeenCalledExactlyOnceWith(
			REPO,
			7,
			{ action: "approve" },
			"abc123"
		);
	});

	it("gives the refusal's reason", async () => {
		const s = source(OK({ status: "ok", data: { status: "refused", reason: "Not open." } }));
		expect(await approvePull(s, SIGNED_IN, NOW, AT)).toEqual({
			state: "refused",
			reason: "Not open.",
		});
	});

	it("sends nothing when the holder is offline", async () => {
		const offline = viewWith([githubUser("dev-gone")]);
		const s = source(DONE);
		const acted = await approvePull(s, offline, NOW, AT);
		expect(acted).toEqual({
			state: "refused",
			reason: "Approving needs Unknown device, which is offline.",
		});
		expect(s.pullAction).not.toHaveBeenCalled();
	});
});

describe("approvedByYou", () => {
	it("is true when your latest verdict approves the head", () => {
		const pr = detail(
			7,
			{},
			{ reviews: [review("You", "approved"), review("you", "commented")] }
		);
		expect(approvedByYou(pr, "you")).toBe(true);
	});

	it("is false for an approval of an older head, or one you took back", () => {
		expect(
			approvedByYou(detail(7, {}, { reviews: [review("you", "approved", "old")] }), "you")
		).toBe(false);
		const changed = [review("you", "approved"), review("you", "changes_requested")];
		expect(approvedByYou(detail(7, {}, { reviews: changed }), "you")).toBe(false);
		expect(approvedByYou(detail(7, {}, { reviews: [review("them", "approved")] }), "you")).toBe(
			false
		);
	});
});

describe("approveUnavailableReason", () => {
	const ready: GithubSignIn = { state: "ready", device: "dev-mac", name: "Mac", login: "you" };

	it("is null when you can approve", () => {
		expect(approveUnavailableReason(detail(7), ready)).toBeNull();
	});

	it("says why you can't", () => {
		expect(approveUnavailableReason(detail(7, { state: "merged" }), ready)).toBe(
			"This PR isn't open anymore."
		);
		expect(approveUnavailableReason(detail(7), { state: "none" })).toBe(
			"Sign in to GitHub in Settings to approve here."
		);
		expect(approveUnavailableReason(detail(7, { author: "You" }), ready)).toBe(
			"GitHub doesn't let you approve your own PR."
		);
		const approved = detail(7, {}, { reviews: [review("you", "approved")] });
		expect(approveUnavailableReason(approved, ready)).toBe("You already approved this commit.");
	});
});

describe("commentOnPull, resolveThread and reviewPull", () => {
	it("say it at the head shown", async () => {
		const s = source(DONE);
		const spot = { side: "new", line: 4 } as const;
		const lines = [{ path: "a.ts", start: spot, end: spot, body: "Why?" }];
		const sent = { verdict: "request_changes", body: "Not yet.", lines } as const;
		await commentOnPull(s, SIGNED_IN, NOW, AT, null, "Thanks.");
		await commentOnPull(s, SIGNED_IN, NOW, AT, "t1", "Fixed.");
		await resolveThread(s, SIGNED_IN, NOW, AT, "t1", true);
		await reviewPull(s, SIGNED_IN, NOW, AT, sent);
		expect(s.pullAction.mock.calls).toEqual([
			[REPO, 7, { action: "comment", thread: null, body: "Thanks." }, "abc123"],
			[REPO, 7, { action: "comment", thread: "t1", body: "Fixed." }, "abc123"],
			[REPO, 7, { action: "resolve", thread: "t1", resolved: true }, "abc123"],
			[REPO, 7, { action: "review", ...sent }, "abc123"],
		]);
	});

	it("say what's missing without asking", async () => {
		const s = source(DONE);
		expect(await commentOnPull(s, viewWith([]), NOW, AT, null, "Thanks.")).toEqual({
			state: "refused",
			reason: "Sign in to GitHub in Settings to comment and review here.",
		});
		expect(s.pullAction).not.toHaveBeenCalled();
	});
});

describe("rerunChecks and setAutoMerge", () => {
	it("ask for it at the head shown", async () => {
		const s = source(DONE);
		expect(await rerunChecks(s, SIGNED_IN, NOW, AT, "job/9")).toEqual({ state: "done" });
		expect(await setAutoMerge(s, SIGNED_IN, NOW, AT, "squash")).toEqual({ state: "done" });
		expect(await setAutoMerge(s, SIGNED_IN, NOW, AT, null)).toEqual({ state: "done" });
		expect(s.pullAction.mock.calls).toEqual([
			[REPO, 7, { action: "rerun", check: "job/9" }, "abc123"],
			[REPO, 7, { action: "auto_merge", method: "squash" }, "abc123"],
			[REPO, 7, { action: "auto_merge", method: null }, "abc123"],
		]);
	});

	it("say what's missing without asking", async () => {
		const s = source(DONE);
		expect(await rerunChecks(s, viewWith([]), NOW, AT, null)).toEqual({
			state: "refused",
			reason: "Sign in to GitHub in Settings to run checks again here.",
		});
		expect(s.pullAction).not.toHaveBeenCalled();
	});
});
