// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import {
	agentScreenId,
	fileScreenId,
	inSheet,
	isSheet,
	noteScreenId,
	presentationOf,
	pullScreenId,
	runScreenId,
} from "./navigation";

describe("presentationOf", () => {
	it("leaves it out for what isn't a sheet, which then opens over one", () => {
		expect(presentationOf("TaskEditor")).toEqual({ presentation: "modal" });
		// Even "card" would put it under the sheet.
		expect(presentationOf("Agent")).not.toHaveProperty("presentation");
	});
});

describe("inSheet", () => {
	const inbox = { key: "Inbox-1", name: "Inbox" };
	const editor = { key: "TaskEditor-1", name: "TaskEditor" };
	const agent = { key: "Agent-1", name: "Agent" };

	it("holds for a sheet and for what opens over one, as from a notification", () => {
		expect(isSheet("TaskEditor")).toBe(true);
		expect(inSheet([inbox, editor], editor)).toBe(true);
		expect(inSheet([inbox, editor, agent], agent)).toBe(true);
		// Before the stack lists it, too.
		expect(inSheet([inbox, editor], agent)).toBe(true);
	});

	it("doesn't for a screen under a sheet, or with none", () => {
		expect(isSheet("Agent")).toBe(false);
		expect(inSheet([inbox, agent, editor], agent)).toBe(false);
		expect(inSheet([inbox, agent], agent)).toBe(false);
	});
});

describe("agentScreenId", () => {
	it("gives each agent its own screen, and keeps one agent's screen for a new prompt", () => {
		expect(agentScreenId({ params: { agent: "a1" } })).not.toBe(
			agentScreenId({ params: { agent: "a2" } })
		);
		expect(agentScreenId({ params: { agent: "a1", attention: "e1" } })).toBe(
			agentScreenId({ params: { agent: "a1" } })
		);
	});
});

describe("noteScreenId", () => {
	it("gives each note its own screen, and keeps one note's screen when it was just made", () => {
		expect(noteScreenId({ params: { project: "p1", note: "n1" } })).not.toBe(
			noteScreenId({ params: { project: "p1", note: "n2" } })
		);
		expect(noteScreenId({ params: { project: "p1", note: "n1" } })).not.toBe(
			noteScreenId({ params: { project: "p2", note: "n1" } })
		);
		expect(noteScreenId({ params: { project: "p1", note: "n1", made: true } })).toBe(
			noteScreenId({ params: { project: "p1", note: "n1" } })
		);
	});
});

describe("fileScreenId", () => {
	it("gives each of an agent's files its own screen, and keeps it for another line", () => {
		expect(fileScreenId({ params: { agent: "a1", path: "src/a.ts" } })).not.toBe(
			fileScreenId({ params: { agent: "a1", path: "src/b.ts" } })
		);
		expect(fileScreenId({ params: { agent: "a1", path: "src/a.ts" } })).not.toBe(
			fileScreenId({ params: { agent: "a2", path: "src/a.ts" } })
		);
		expect(fileScreenId({ params: { agent: "a1", path: "src/a.ts", line: 12 } })).toBe(
			fileScreenId({ params: { agent: "a1", path: "src/a.ts" } })
		);
	});
});

describe("pullScreenId", () => {
	it("gives each PR its own screen, the same for a repository in any case", () => {
		const pull = { device: "d1", repo: "owner/repo", number: 7 };
		expect(pullScreenId({ params: pull })).not.toBe(
			pullScreenId({ params: { ...pull, number: 8 } })
		);
		expect(pullScreenId({ params: pull })).not.toBe(
			pullScreenId({ params: { ...pull, device: "d2" } })
		);
		expect(pullScreenId({ params: pull })).toBe(
			pullScreenId({ params: { ...pull, repo: "Owner/Repo" } })
		);
	});

	it("keeps a merge request on a GitLab apart from a GitHub PR of the same path", () => {
		const pull = { device: "d1", repo: "owner/repo", number: 7 };
		const mr = { ...pull, host: "gitlab.com", forge: "gitlab" } as const;
		expect(pullScreenId({ params: mr })).not.toBe(pullScreenId({ params: pull }));
		expect(pullScreenId({ params: mr })).toBe(
			pullScreenId({ params: { ...mr, host: "GitLab.com" } })
		);
	});
});

describe("runScreenId", () => {
	it("gives each run its own screen", () => {
		const run = { device: "d1", project: "p1", workflow: "pipeline", run: "r1" };
		expect(runScreenId({ params: run })).toBe(runScreenId({ params: { ...run } }));
		expect(runScreenId({ params: run })).not.toBe(
			runScreenId({ params: { ...run, run: "r2" } })
		);
		expect(runScreenId({ params: run })).not.toBe(
			runScreenId({ params: { ...run, workflow: "review" } })
		);
		expect(runScreenId({ params: run })).not.toBe(
			runScreenId({ params: { ...run, device: "d2" } })
		);
	});
});
