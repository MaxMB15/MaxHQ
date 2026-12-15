// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it, vi } from "vitest";

import type { TimelineItem } from "../bindings";
import { EMPTY_TIMELINE } from "../timeline/apply";
import { createTimelineStore } from "../timeline/store";
import { turnEnded, watchFileChanges } from "./follow";
import { changeStatus, comparedWith, filesText, nothingChanged, standing } from "./look";
import { trustIn } from "./trust";

describe("standing", () => {
	const at = {
		branch: "fix-login",
		head: "h1",
		upstream: "origin/fix-login",
		ahead: 0,
		behind: 0,
		unpushed: 0,
	};

	it("says where the branch is against the one it follows", () => {
		expect(standing(at)).toBe("Level with origin/fix-login");
		expect(standing({ ...at, ahead: 1 })).toBe("1 commit ahead of origin/fix-login");
		expect(standing({ ...at, behind: 2 })).toBe("2 commits behind origin/fix-login");
		expect(standing({ ...at, ahead: 2, behind: 3 })).toBe(
			"2 commits ahead of origin/fix-login and 3 behind"
		);
	});

	it("says what a branch that follows none has only here", () => {
		const alone = { ...at, upstream: null };
		expect(standing({ ...alone, unpushed: 2 })).toBe("2 unpushed commits");
		expect(standing(alone)).toBe("Follows no remote branch");
		expect(standing({ ...alone, branch: null })).toBeNull();
		expect(standing({ ...alone, head: null })).toBe("No commits yet");
	});
});

describe("the words", () => {
	it("count files, and put a conflict before how the file changed", () => {
		expect(filesText(1)).toBe("1 file");
		expect(filesText(2_000)).toBe("2,000 files");
		expect(changeStatus({ conflict: false, status: "removed" })).toBe("Deleted");
		expect(changeStatus({ conflict: true, status: "modified" })).toBe("Conflict");
	});

	it("fall back to the last commit when there's no branch to compare with", () => {
		const branch = { kind: "branch", base: null } as const;
		expect(comparedWith(branch, "origin/main")).toBe("Compared with origin/main");
		expect(comparedWith(branch, null)).toBe("Compared with the last commit");
		expect(nothingChanged(branch, "origin/main")).toBe(
			"This branch adds nothing to origin/main."
		);
		expect(nothingChanged({ kind: "uncommitted" }, null)).toBe("Everything is committed.");
	});
});

describe("turnEnded", () => {
	it("is the step from a turn, or a prompt in one, to none", () => {
		const busy = { state: "busy" } as never;
		const idle = { state: "idle" } as never;
		const asking = { state: "needs_input", attention: "x" } as never;
		expect(turnEnded(busy, idle)).toBe(true);
		expect(turnEnded(asking, idle)).toBe(true);
		expect(turnEnded(busy, asking)).toBe(false);
		expect(turnEnded(idle, idle)).toBe(false);
	});
});

describe("watchFileChanges", () => {
	const change = (id: string, status: TimelineItem["status"]) =>
		({ id, kind: "file_change", status, changes: [] }) as unknown as TimelineItem;
	const state = (...items: TimelineItem[]) => ({
		...EMPTY_TIMELINE,
		status: "ready" as const,
		items: new Map(items.map((item) => [item.id, item])),
		order: items.map((item) => item.id),
	});

	it("hears each change as it finishes, and none the timeline opened with", () => {
		const store = createTimelineStore();
		const landed = vi.fn();
		const stop = watchFileChanges(store, landed);
		store.setState(state(change("one", "completed")));
		expect(landed).not.toHaveBeenCalled();
		store.setState(state(change("one", "completed"), change("two", "running")));
		expect(landed).not.toHaveBeenCalled();
		store.setState(state(change("one", "completed"), change("two", "completed")));
		expect(landed).toHaveBeenCalledTimes(1);
		store.setState({ loadingOlder: true });
		expect(landed).toHaveBeenCalledTimes(1);
		stop();
		store.setState(state(change("three", "completed")));
		expect(landed).toHaveBeenCalledTimes(1);
	});
});

describe("trustIn", () => {
	it("keeps one yes for each checkout, and follows the agent to another", () => {
		const held: { text: string | null } = { text: "garbled" };
		const storage = {
			read: () => held.text,
			write: (text: string) => {
				held.text = text;
			},
		};
		let workspace: string | undefined = "w1";
		const trust = trustIn(storage, () => workspace);
		expect(trust.read()).toBeNull();
		trust.write("t1");
		workspace = "w2";
		expect(trust.read()).toBeNull();
		trust.write("t2");
		workspace = "w1";
		expect(trust.read()).toBe("t1");
		workspace = undefined;
		expect(trust.read()).toBeNull();
	});

	it("holds for this run when it can't be saved", () => {
		const trust = trustIn(
			{
				read: () => null,
				write: () => {
					throw new Error("full");
				},
			},
			() => "w1"
		);
		trust.write("t1");
		expect(trust.read()).toBe("t1");
	});
});
