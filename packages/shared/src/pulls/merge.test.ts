// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { detail } from "../test/pulls";

import type { GithubSignIn } from "./devices";
import { allowedMergeMethods, mergeUnavailableReason } from "./merge";

const READY: GithubSignIn = { state: "ready", device: "dev-mac", name: "Mac", login: "you" };

describe("allowedMergeMethods", () => {
	it("gives the repository's methods in menu order", () => {
		const pr = detail(1, {}, { merge_methods: ["rebase", "merge", "squash"] });
		expect(allowedMergeMethods(pr)).toEqual(["squash", "merge", "rebase"]);
		expect(allowedMergeMethods(detail(1, {}, { merge_methods: ["merge"] }))).toEqual(["merge"]);
	});
});

describe("mergeUnavailableReason", () => {
	it("is null for an open PR you can merge", () => {
		expect(mergeUnavailableReason(detail(1), READY)).toBeNull();
	});

	it("says why a PR can't merge", () => {
		const reason = (pr: ReturnType<typeof detail>) => mergeUnavailableReason(pr, READY);
		expect(reason(detail(1, { state: "merged" }))).toBe("This PR has been merged.");
		expect(reason(detail(1, { state: "closed" }))).toBe("Reopen this PR before merging.");
		expect(reason(detail(1, { draft: true }))).toBe(
			"Mark this draft ready for review before merging."
		);
		expect(reason(detail(1, { mergeable: "conflicting" }))).toBe(
			"Resolve the branch conflicts before merging."
		);
		expect(reason(detail(1, {}, { merge_methods: [] }))).toBe(
			"This repository has no available merge methods."
		);
	});

	it("needs your sign-in on a device that's online", () => {
		expect(mergeUnavailableReason(detail(1), { state: "none" })).toBe(
			"Sign in to GitHub in Settings to merge here."
		);
		expect(mergeUnavailableReason(detail(1), { ...READY, state: "offline" })).toBe(
			"Merging needs Mac, which is offline."
		);
	});

	it("says a PR is merged before asking for a sign-in", () => {
		expect(mergeUnavailableReason(detail(1, { state: "merged" }), { state: "none" })).toBe(
			"This PR has been merged."
		);
	});

	it("words a merge request's reasons as GitLab's, naming its host", () => {
		const mr = (over: Parameters<typeof detail>[1] = {}) => {
			const pr = detail(4, over);
			const key = { repo: "group/sub/app", number: 4, host: "gitlab.com", forge: "gitlab" };
			return { ...pr, summary: { ...pr.summary, key: key as typeof pr.summary.key } };
		};
		expect(mergeUnavailableReason(mr({ state: "merged" }), READY)).toBe(
			"This MR has been merged."
		);
		expect(mergeUnavailableReason(mr({ state: "closed" }), READY)).toBe(
			"Reopen this MR before merging."
		);
		expect(mergeUnavailableReason(mr(), { state: "none" })).toBe(
			"Sign in to gitlab.com in Settings to merge and approve here."
		);
		expect(mergeUnavailableReason(mr(), { state: "read_only" })).toBe(
			"Your sign-in to gitlab.com only reads. Sign in again without Read only to merge and approve here."
		);
		expect(mergeUnavailableReason(mr(), READY)).toBeNull();
	});
});
