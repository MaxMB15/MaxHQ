// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { AutoMerge, MergeWait, PullKey } from "../bindings";
import { MIN, NOW } from "../test/build";
import { detail } from "../test/pulls";
import { applySnapshot } from "../view/replica";

import {
	autoMergeNow,
	forTheseCommits,
	mergeWaitOf,
	mergeWaitOfPush,
	mergeWaitText,
} from "./waits";

const GITHUB: PullKey = { repo: "octo/app", number: 12 };
const GITLAB: PullKey = { repo: "octo/app", number: 12, host: "gitlab.com", forge: "gitlab" };

const wait = (id: string, over: Partial<MergeWait> = {}): MergeWait => ({
	id,
	device: "dev-mac",
	pull: GITHUB,
	title: "Fix the build",
	head_sha: "abc",
	at: NOW,
	now: { state: "waiting" },
	changed_at: NOW,
	...over,
});

describe("mergeWaitOf", () => {
	it("is the PR's latest, on its own host", () => {
		const waits = [
			wait("old", { at: NOW - 1 }),
			wait("new", { pull: { ...GITHUB, repo: "Octo/App" } }),
			wait("lab", { pull: GITLAB, at: NOW + 1 }),
		];
		const entities = waits.map((one) => ({ entity: "merge_wait" as const, ...one }));
		const view = applySnapshot({ seq: 1, entities });
		expect(mergeWaitOf(view, GITHUB)?.id).toBe("new");
		expect(mergeWaitOf(view, GITLAB)?.id).toBe("lab");
		expect(mergeWaitOf(view, { ...GITHUB, number: 13 })).toBeNull();
	});
});

describe("mergeWaitText", () => {
	it("says what became of it, and who turned it off", () => {
		const text = (now: MergeWait["now"], pull = GITHUB) => mergeWaitText({ now, pull });
		expect(text({ state: "waiting" })).toBeNull();
		expect(text({ state: "turned_off", by_forge: false })).toBe(
			"New commits arrived, so MaxHQ turned merging off. Turn it on again?"
		);
		expect(text({ state: "turned_off", by_forge: true }, GITLAB)).toBe(
			"New commits arrived, so GitLab turned merging off. Turn it on again?"
		);
		expect(text({ state: "still_on", reason: "Sign in again." })).toBe(
			"New commits arrived, and MaxHQ couldn't turn merging off. GitHub may merge them. Sign in again."
		);
		expect(text({ state: "merged_unseen" })).toMatch(/^GitHub merged it with new commits/);
	});
});

describe("autoMergeNow", () => {
	const on = { state: "on", method: "squash", by: "you" } as const;
	const shown = (now: MergeWait["now"] | null, auto_merge: AutoMerge, changed_at = NOW) => {
		const pr = detail(12, {}, { auto_merge });
		const one = wait("w", {
			pull: pr.summary.key,
			changed_at,
			now: now ?? { state: "waiting" },
		});
		const entities = now ? [{ entity: "merge_wait" as const, ...one }] : [];
		return autoMergeNow(applySnapshot({ seq: 1, entities }), pr, NOW + 1_000);
	};

	it("says it's on, and only for these commits when MaxHQ watches them", () => {
		const text = "On, once its checks pass: Squash and merge, set by you";
		expect(shown(null, on)).toEqual({ on: text, note: null, these: false });
		expect(shown({ state: "waiting" }, on)).toEqual({ on: text, note: null, these: true });
	});

	it("says new commits turned it off, past a read from before", () => {
		const off = { state: "turned_off", by_forge: false } as const;
		const note = expect.stringMatching(/^New commits arrived/);
		expect(shown(off, { state: "off" })).toEqual({ on: null, note, these: false });
		expect(shown(off, on)).toEqual({ on: null, note, these: false });
		// Turned on again on the forge, long after.
		expect(shown(off, on, NOW - 5 * MIN)).toMatchObject({ on: expect.any(String), note: null });
	});
});

describe("forTheseCommits", () => {
	it("is honest about how long GitHub goes on", () => {
		expect(forTheseCommits(GITLAB)).toBe("New commits turn it off.");
		expect(forTheseCommits(GITHUB)).toMatch(/within 10 seconds.*they merge too\.$/);
	});
});

describe("mergeWaitOfPush", () => {
	it("names the wait, and nothing for another push", () => {
		expect(mergeWaitOfPush("merge-wait:w-1")).toBe("w-1");
		expect(mergeWaitOfPush("run-gate:g-1")).toBeNull();
	});
});
