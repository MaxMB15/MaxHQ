// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { CLEAN_UP_DEFAULTS, CLEAN_UP_SINCE, type CleanedUp, type CleanUpReason } from "../bindings";
import { mockCleanUp, noCleanUp, sampleCleanUp, sampleWorktree } from "../data/mock-clean-up";
import { MAC } from "../data/mock-view";
import { device, entities, link, NOW } from "../test/build";
import { applySnapshot } from "../view/replica";

import {
	cleansUp,
	clearQuestion,
	confirmQuestion,
	deleteCall,
	deleteQuestion,
	heldIn,
	picksOf,
	reasonText,
	removable,
	removedText,
	removeQuestion,
	sumText,
	waitingText,
	worktreeFacts,
	worktreeLines,
	worktreeName,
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
			[
				"Merged into origin/main",
				"MaxHQ can't tell who made it and why, so it waits for you",
			],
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
			[{ kind: "agent_deleted" }, "Its agent was deleted without it"],
			[{ kind: "session_lately" }, "The Claude session that made it was at work lately"],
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
			/^18\.4 GB, 17\.9 GB of it build folders, last used /
		);
		expect(worktreeFacts({ ...one, build_bytes: 0 }, NOW)).toMatch(/^18\.4 GB, last used /);
		expect(worktreeFacts({ ...one, bytes: null }, NOW)).toMatch(/^last used /);
	});

	it("calls a sub-agent's worktree by what it was to do", () => {
		const one = sampleWorktree("agent-a1b2c3d4e5f607182", {}, NOW);
		expect(worktreeName(one)).toBe("agent-a1b2c3d4e5f607182");
		expect(worktreeName({ ...one, title: "Check the invoices" })).toBe("Check the invoices");
		expect(worktreeName({ path: null })).toBeNull();
	});

	it("sums what's ready to go, and says when there's nothing", () => {
		const list = sampleCleanUp(NOW);
		expect(waitingText(list)).toBe("4 worktrees, about 34.7 GB");
		expect(waitingText({ ...list, worktrees: [] })).toBe("Nothing to clean up");
		expect(waitingText({ ...list, worktrees: [], looked_at: null })).toBe("Not looked yet");
	});

	it("names every file that is nowhere else before a removal", () => {
		const list = sampleCleanUp(NOW);
		const [certain, suggested] = [worktreesIn(list, "certain"), worktreesIn(list, "suggested")];
		expect(removeQuestion(certain, 14).lines).toBeUndefined();
		const question = removeQuestion([...certain, ...suggested], 14);
		expect(question.title).toBe("Remove 4 worktrees, about 34.7 GB?");
		expect(question.detail).toContain("It keeps the others whole for 14 days");
		expect(question.lines?.items).toEqual(["billing: Only here: .env.local"]);
		expect(question.lines?.note).toBe("After 14 days these are gone for good.");
		expect(picksOf(certain)[0]).toEqual({
			path: certain[0]?.path,
			commit: certain[0]?.commit,
			reasons: [],
		});
	});

	it("says what turning it on removes now and what goes after", () => {
		const question = confirmQuestion(sampleCleanUp(NOW), filledCleanUp({ hold_days: 30 }));
		expect(question.detail).toContain("Under Finished now: 2 worktrees, about 27.5 GB.");
		expect(question.detail).toContain("5 a day at most");
		expect(question.detail).toContain("nothing used it for 3 days");
		expect(question.detail).toContain("MaxHQ keeps it for 30 days");
		expect(question.detail).toContain("or Claude Code for a sub-agent");
		expect(question.detail).toContain("The rest always waits for you");
	});

	it("names each build folder before it's deleted for good", () => {
		const old = worktreesIn(sampleCleanUp(NOW), "look_first").find((one) => one.clear_builds)!;
		const question = clearQuestion(old);
		expect(question.title).toBe("Clear the build folders of dark-mode?");
		expect(question.detail).toContain("nothing brings them back");
		expect(question.lines).toEqual({
			label: "Deleted for good",
			items: ["node_modules", "target"],
			note: "About 12.2 GB in all.",
		});
	});

	it("says what a device still holds, for how long, and that deleting it is final", () => {
		const day = 24 * 60 * 60 * 1000;
		const gone = (change: Partial<CleanedUp>): CleanedUp => ({
			id: "one",
			at: NOW - 3 * day,
			counts_from: NOW - 3 * day,
			repo: "/work/app",
			path: "/work/app-fix",
			branch: "fix",
			commit: "abc",
			bytes: 2_000_000_000,
			by_itself: false,
			held: true,
			taken: false,
			...change,
		});
		const shown = filledCleanUp({ mode: "suggest" });
		const text = (change: Partial<CleanedUp>, settings = shown) =>
			removedText(gone(change), settings, NOW);
		expect(text({})).toBe("Removed 3 d ago, 2 GB, deleted for good in 11 days");
		expect(text({ counts_from: NOW - 20 * day })).toContain("deleted for good soon");
		// The days of one that went by itself start with the bell's notice.
		const itself = { by_itself: true, at: NOW - 20 * day };
		expect(text({ ...itself, counts_from: NOW })).toContain("deleted for good in 14 days");
		expect(text({ ...itself, counts_from: null })).toBe("Went by itself 20 d ago, 2 GB");
		const waits = "Its repository isn't there.";
		expect(text({ waits })).toBe(`Removed 3 d ago, 2 GB. It's still here: ${waits}`);
		// Turned off, it deletes nothing.
		expect(text({}, { ...shown, mode: "off" })).toBe("Removed 3 d ago, 2 GB");
		expect(text({ taken: true })).toContain("Something else is in its place now.");
		const stuck = "Some of it couldn't be deleted.";
		expect(text({ stuck })).toBe(
			`Removed 3 d ago, 2 GB. Not all of it could be deleted: ${stuck}`
		);
		expect(text({ turned_up: ["notes/idea.md"] })).toContain("last looked: notes/idea.md");
		expect(text({ held: false, path: null })).toBe("Removed 3 d ago, 2 GB");

		const branch = gone({ id: "two", held: false, path: null });
		const held = heldIn({ ...sampleCleanUp(NOW), removed: [gone({}), branch] });
		expect(sumText(held)).toBe("1 worktree, about 2 GB");
		expect(deleteCall(held)).toEqual({ kind: "delete_now", ids: ["one"] });
		expect(deleteQuestion(held).title).toBe("Delete 1 worktree, about 2 GB for good?");
		expect(deleteQuestion(held).lines.items).toEqual(["/work/app-fix"]);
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
