// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { CheckState, PullCheck, PullReview } from "../bindings";
import { detail } from "../test/pulls";

import { checksLine, mergeConcerns, mergeQuestion } from "./concerns";

const checks = (...states: CheckState[]): PullCheck[] =>
	states.map((state, i) => ({ name: `check ${i}`, state, url: null }));
const review = (author: string, verdict: PullReview["verdict"]): PullReview => ({
	author,
	verdict,
	commit_sha: "abc123",
	at: null,
});

describe("checksLine", () => {
	it("counts the checks that failed or run, without the skipped ones", () => {
		const failing = detail(
			1,
			{ checks: "failing" },
			{ checks: checks("failing", "passing", "passing", "skipped") }
		);
		expect(checksLine(failing)).toBe("1 of 3 checks failing");
		const pending = detail(
			1,
			{ checks: "pending" },
			{ checks: checks("pending", "pending", "passing") }
		);
		expect(checksLine(pending)).toBe("2 of 3 checks still running");
	});

	it("says it without numbers when there's nothing to count", () => {
		expect(checksLine(detail(1))).toBe("Checks passing");
		expect(checksLine(detail(1, { checks: "failing" }))).toBe("Checks failing");
		expect(checksLine(detail(1, { checks: "none" }))).toBe("No checks");
	});
});

describe("mergeConcerns", () => {
	it("has none for a PR whose checks passed and nobody asked for changes", () => {
		const pr = detail(1, { review: "approved" }, { reviews: [review("sam", "approved")] });
		expect(mergeConcerns(pr)).toEqual([]);
		expect(mergeConcerns(detail(1, { checks: "none" }))).toEqual([]);
	});

	it("names failing checks, running ones and who asked for changes", () => {
		const pr = detail(
			1,
			{ checks: "failing", review: "changes_requested" },
			{
				checks: checks("failing", "failing", "pending", "passing"),
				reviews: [
					review("sam", "changes_requested"),
					review("alex", "approved"),
					review("sam", "commented"),
				],
			}
		);
		expect(mergeConcerns(pr)).toEqual([
			"2 of 4 checks are failing.",
			"1 of 4 checks is still running.",
			"sam asked for changes.",
		]);
	});

	it("goes by the PR's own state where the lists don't say", () => {
		const pr = detail(1, { checks: "pending", review: "changes_requested" });
		expect(mergeConcerns(pr)).toEqual([
			"Checks are still running.",
			"A reviewer asked for changes.",
		]);
		expect(mergeConcerns(detail(1, { checks: "unknown" }))).toEqual([
			"MaxHQ can't tell how its checks stand.",
		]);
	});

	it("leaves out a reviewer who approved since", () => {
		const reviews = [review("sam", "changes_requested"), review("sam", "approved")];
		expect(mergeConcerns(detail(1, { review: "approved" }, { reviews }))).toEqual([]);
	});
});

describe("mergeQuestion", () => {
	it("names the PR, where it goes and the method, which its button says too", () => {
		const pr = detail(1234, { title: "Fix the header", base: "main" });
		expect(mergeQuestion(pr, "squash")).toEqual({
			title: "Merge pull request #1234?",
			detail: "Squash and merge: Fix the header, into main in owner/repo. You can't undo a merge.",
			action: "Squash and merge",
		});
		expect(mergeQuestion(pr, "merge").action).toBe("Create a merge commit");
	});

	it("starts with what speaks against it", () => {
		const pr = detail(1, { checks: "failing" }, { checks: checks("failing", "passing") });
		expect(mergeQuestion(pr, "squash").detail).toMatch(
			/^1 of 2 checks is failing\. Squash and merge: /
		);
	});

	it("names a merge request by its number as GitLab writes it", () => {
		const pr = detail(12, { title: "Fix the header", base: "main" });
		const key = { repo: "group/app", number: 12, host: "gitlab.com", forge: "gitlab" } as const;
		expect(mergeQuestion({ ...pr, summary: { ...pr.summary, key } }, "squash")).toMatchObject({
			title: "Merge MR !12?",
			detail: "Squash and merge: Fix the header, into main in group/app. You can't undo a merge.",
		});
	});
});
