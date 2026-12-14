// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DataSource } from "../data/source";
import type { GitItemRef, GitTarget } from "./draft";
import { createGitPills, GIT_LOOKUP_DELAY_MS, gitFinder, shownItem, shownItems } from "./git-pills";

const item = (number: number): GitItemRef =>
	({
		type: "git_item",
		repo: "owner/repo",
		number,
		kind: "issue",
		state: "open",
		title: `Item ${number}`,
		url: `https://example.com/issues/${number}`,
	}) as GitItemRef;

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("createGitPills", () => {
	it("looks each new number up after a pause and shows the ones it finds", async () => {
		const asked: GitTarget[] = [];
		const store = createGitPills(async (target) => {
			asked.push(target);
			return target.number === 4 ? item(4) : null;
		});
		store.getState().want([
			{ repo: null, number: 4 },
			{ repo: null, number: 5 },
		]);
		expect(asked).toEqual([]);
		await vi.advanceTimersByTimeAsync(GIT_LOOKUP_DELAY_MS);
		expect(asked).toHaveLength(2);
		expect(shownItem(store.getState(), "#4")).toEqual(item(4));
		expect(store.getState().lookups.get("#5")).toEqual({ state: "missing" });
	});

	it("drops a lookup for a number typed away before the pause ends", async () => {
		const asked: GitTarget[] = [];
		const store = createGitPills(async (target) => {
			asked.push(target);
			return null;
		});
		store.getState().want([{ repo: null, number: 1 }]);
		store.getState().want([{ repo: null, number: 12 }]);
		await vi.advanceTimersByTimeAsync(GIT_LOOKUP_DELAY_MS);
		expect(asked).toEqual([{ repo: null, number: 12 }]);
	});

	it("shows a seeded item at once, and stops showing one kept as text", () => {
		const store = createGitPills(async () => null);
		store.getState().seed(new Map([["#9", item(9)]]));
		expect(shownItems(store.getState(), "see #9 and #9")).toEqual([item(9)]);
		store.getState().keep("#9");
		expect(shownItems(store.getState(), "see #9")).toEqual([]);
		store.getState().seed(new Map([["#9", item(9)]]));
		expect(shownItem(store.getState(), "#9")).toEqual(item(9));
	});
});

describe("gitFinder", () => {
	const nested = { ...item(12), repo: "group/sub/app" } as GitItemRef;
	const sourceFinding = (items: GitItemRef[]) => {
		const findGitItems = vi.fn<DataSource["findGitItems"]>(async () => ({
			repo: null,
			items,
			unavailable: null,
		}));
		return { source: { findGitItems } as unknown as DataSource, findGitItems };
	};

	it("looks a nested repo up on the agent's own GitLab host", async () => {
		const { source, findGitItems } = sourceFinding([nested]);
		const find = gitFinder(source, "a1", "gitlab.example.com");
		expect(await find({ repo: "group/sub/app", number: 12 })).toEqual(nested);
		expect(findGitItems).toHaveBeenCalledWith(
			"a1",
			"12",
			"group/sub/app",
			"gitlab.example.com"
		);
		await find({ repo: null, number: 12 });
		expect(findGitItems).toHaveBeenLastCalledWith("a1", "12");
	});

	it("asks nothing for a nested repo without a GitLab host, since GitHub has none", async () => {
		const { source, findGitItems } = sourceFinding([nested]);
		expect(await gitFinder(source, "a1")({ repo: "group/sub/app", number: 12 })).toBeNull();
		expect(findGitItems).not.toHaveBeenCalled();
		await gitFinder(source, "a1")({ repo: "owner/repo", number: 4 });
		expect(findGitItems).toHaveBeenCalledWith("a1", "4", "owner/repo");
	});

	it("keeps the host a pasted link names", async () => {
		const { source, findGitItems } = sourceFinding([]);
		await gitFinder(source, "a1", "gitlab.com")({ repo: "g/a", number: 3, host: "code.test" });
		expect(findGitItems).toHaveBeenCalledWith("a1", "3", "g/a", "code.test");
	});
});
