// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { CLEAN_UP_DEFAULTS, CLEAN_UP_SINCE, type CleanUpReason } from "../bindings";
import { mockCleanUp, noCleanUp, sampleCleanUp, sampleWorktree } from "../data/mock-clean-up";
import { MAC } from "../data/mock-view";
import { device, entities, link, NOW } from "../test/build";
import { applySnapshot } from "../view/replica";

import {
	cleansUp,
	confirmQuestion,
	picksOf,
	reasonText,
	removable,
	removeQuestion,
	waitingText,
	worktreeFacts,
	worktreeLines,
	worktreesIn,
	workText,
} from "./clean-up";
import { cleanUpRows, filledCleanUp, sameCleanUp } from "./settings";

describe("a device's clean-up list", () => {
	it("lets you remove only what's finished and not kept", () => {
		const standing = (value: "certain" | "suggested" | "look_first" | "in_use", kept = false) =>
			removable(sampleWorktree("a", { standing: value, kept }, NOW));
		expect(standing("certain")).toBe(true);
		expect(standing("suggested")).toBe(true);
		expect(standing("look_first")).toBe(false);
		expect(standing("in_use")).toBe(false);
		expect(standing("certain", true)).toBe(false);
	});

	it("puts the largest first in a group and what you keep last", () => {
		const list = sampleCleanUp(NOW);
		const names = (kept: string | null) =>
			worktreesIn(
				{
					...list,
					worktrees: list.worktrees.map((one) => ({
						...one,
						kept: kept !== null && one.path.endsWith(kept),
					})),
				},
				"certain"
			).map((one) => one.path.split("/").at(-1));
		expect(names(null)).toEqual(["login-timeout", "search-index"]);
		expect(names("login-timeout")).toEqual(["search-index", "login-timeout"]);
	});

	it("says why a worktree stands where it does", () => {
		const suggested = worktreesIn(sampleCleanUp(NOW), "suggested");
		expect(suggested.map(worktreeLines)).toEqual([
			["Merged into origin/main", "Not in a folder that agents make worktrees in"],
			["Merged into origin/main", "Only here: .env.local"],
		]);
		// Its commits are safe elsewhere, but nothing merged them.
		const carried = worktreesIn(sampleCleanUp(NOW), "look_first").at(-1)!;
		expect(worktreeLines(carried)).toEqual([
			"Not merged, but origin/sidebar-2 carries its commits on",
		]);
		expect(removable(carried)).toBe(false);
		const reasons: [CleanUpReason, string][] = [
			[{ kind: "changed", files: 1 }, "1 file not committed"],
			[{ kind: "not_merged", commits: 3 }, "3 commits not merged"],
			// A number that names something has no thousands separator.
			[{ kind: "pull_open", number: 1234 }, "#1234 is still open"],
			[{ kind: "locked", reason: "" }, "Locked in git"],
			[
				{ kind: "unchecked", what: "processes", reason: "the list misses process 7" },
				"Couldn't check what's running: the list misses process 7",
			],
			[
				{ kind: "ignored_files", names: [".env", "a"], more: 4 },
				"Only here: .env, a and 4 more",
			],
		];
		for (const [reason, text] of reasons) expect(reasonText(reason)).toBe(text);
	});

	it("says what a worktree takes and how much of it a build made", () => {
		const one = sampleWorktree("a", {}, NOW);
		expect(worktreeFacts(one, NOW)).toMatch(
			/^18\.4 GB, 17\.9 GB of it build folders, changed /
		);
		expect(worktreeFacts({ ...one, build_bytes: 0 }, NOW)).toMatch(/^18\.4 GB, changed /);
		expect(worktreeFacts({ ...one, bytes: null }, NOW)).toMatch(/^changed /);
	});

	it("sums what's ready to go, and says when there's nothing", () => {
		const list = sampleCleanUp(NOW);
		expect(waitingText(list)).toBe("4 worktrees, about 34.7 GB");
		expect(waitingText({ ...list, worktrees: [] })).toBe("Nothing to clean up");
		expect(waitingText({ ...list, worktrees: [], looked_at: null })).toBe("Not looked yet");
	});

	it("names every file that would go for good before a removal", () => {
		const list = sampleCleanUp(NOW);
		const [certain, suggested] = [worktreesIn(list, "certain"), worktreesIn(list, "suggested")];
		expect(removeQuestion(certain).lines).toBeUndefined();
		const question = removeQuestion([...certain, ...suggested]);
		expect(question.title).toBe("Remove 4 worktrees, about 34.7 GB?");
		expect(question.lines?.items).toEqual(["billing: Only here: .env.local"]);
		expect(picksOf(certain)[0]).toEqual({
			path: certain[0]?.path,
			commit: certain[0]?.commit,
			reasons: [],
		});
	});

	it("says what turning it on removes now and what goes after", () => {
		const question = confirmQuestion(sampleCleanUp(NOW), 3);
		expect(question.detail).toContain("2 worktrees, about 27.5 GB under Finished go now.");
		expect(question.detail).toContain("nothing used it for 3 days");
		expect(question.detail).toContain("only their build folders are cleared");
	});

	it("says how far the device is", () => {
		expect(workText(null)).toBeNull();
		expect(workText({ what: "looking", done: 0, total: 0 })).toBe("Looking");
		expect(workText({ what: "removing", done: 3, total: 31 })).toBe("Removing, 3 of 31");
	});

	it("needs a maxd that cleans up", async () => {
		const at = (protocol: number) =>
			cleansUp(
				applySnapshot({
					seq: 1,
					entities: entities({
						devices: [device({ id: "dev-mac" })],
						links: [link({ id: "mac", protocol })],
					}),
				}),
				"dev-mac"
			);
		expect(at(CLEAN_UP_SINCE)).toBe(true);
		expect(at(CLEAN_UP_SINCE - 1)).toBe(false);
		expect(await noCleanUp.cleanUp(MAC, { kind: "list" })).toEqual({
			status: "ok",
			data: { status: "too_old" },
		});
	});

	it("never removes what isn't finished, whatever it's asked", async () => {
		const mock = mockCleanUp(() => NOW);
		const all = sampleCleanUp(NOW).worktrees;
		const answer = await mock.cleanUp(MAC, { kind: "remove", worktrees: picksOf(all) });
		if (answer.status !== "ok" || answer.data.status !== "listed") throw new Error("no list");
		expect(answer.data.list.worktrees.map((one) => one.standing)).toEqual([
			"look_first",
			"look_first",
			"in_use",
		]);
		expect(answer.data.list.removed).toHaveLength(4);
	});
});

describe("a device's clean-up settings", () => {
	it("fill in the defaults and compare by value", () => {
		expect(filledCleanUp(undefined)).toEqual(CLEAN_UP_DEFAULTS);
		const off = filledCleanUp({ mode: "off" });
		expect(off).toEqual({ ...CLEAN_UP_DEFAULTS, mode: "off" });
		expect(sameCleanUp(off, { ...off })).toBe(true);
		expect(sameCleanUp(off, { ...off, notice_gb: 99 })).toBe(false);
	});

	it("change one setting at a time, and show one picked elsewhere", () => {
		const shown = { ...filledCleanUp(undefined), after_days: 5 };
		const rows = cleanUpRows(shown);
		const row = (key: string) => rows.find((one) => one.key === key)!;
		expect(row("after_days").options.map((one) => one.value)).toEqual([
			"1",
			"3",
			"5",
			"7",
			"14",
			"30",
		]);
		expect(row("after_days").with("14")).toEqual({ ...shown, after_days: 14 });
		expect(row("mode").with("suggest")).toEqual({ ...shown, mode: "suggest" });
		expect(row("mode").with("nonsense")).toEqual(shown);
	});
});
