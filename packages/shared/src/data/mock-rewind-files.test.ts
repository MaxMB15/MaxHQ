// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { Agent, AgentId, Entity, RewindFiles, RewindPick } from "../bindings";
import {
	CUT_SHORT_AGENT,
	MANY_FILES_AGENT,
	REWIND_LEFT,
	REWIND_STAYS,
	SAME_FILES_AGENT,
	mockFinished,
	mockRewindFiles,
	mockRewound,
	mockUndone,
} from "./mock-rewind-files";
import { mockSource } from "./mock-source";

const { entities } = await mockSource().snapshot();
const entityOf = (key: string): Entity | undefined =>
	entities.find((e) => "id" in e && `${e.entity}:${e.id}` === key);
const agentOf = (id: AgentId): Agent => {
	const agent = entityOf(`agent:${id}`);
	if (agent?.entity !== "agent") throw new Error(`no agent ${id}`);
	return agent;
};

const filesOf = (id: AgentId) => mockRewindFiles(agentOf(id), [], entityOf);
const listsOf = (id: AgentId) => {
	const files = filesOf(id);
	if (files.kind !== "changed") throw new Error(`the files of ${id} stay`);
	return files;
};
const pickOf = (files: RewindFiles, more: Partial<RewindPick> = {}): RewindPick => ({
	list: files.kind === "changed" ? files.list : "",
	back: true,
	...more,
});

describe("the files of a sample agent that goes back", () => {
	it("has every reason a file can be in a list for", () => {
		const { back, ask, unsaved } = listsOf("agent-usage-popover");
		expect(new Set(back.files.map(({ change }) => change))).toEqual(
			new Set(["change", "make", "remove"])
		);
		expect(new Set(ask.files.map(({ by }) => by.who))).toEqual(
			new Set(["since", "others", "unknown"])
		);
		expect(new Set(unsaved.files.map(({ why }) => why)).size).toBe(4);
		const ids = [...back.files, ...ask.files].map(({ id }) => id);
		expect(new Set(ids).size).toBe(ids.length);
	});

	it("counts more than it names, and has an agent with nothing to put back", () => {
		const many = listsOf(MANY_FILES_AGENT);
		expect(many.back.files).toHaveLength(200);
		expect(many.back.count).toBeGreaterThan(1_000);
		const same = listsOf(SAME_FILES_AGENT);
		expect([same.back.count, same.ask.count, same.unsaved.count]).toEqual([0, 0, 0]);
	});

	it("has agents whose files stay, each for a reason of its own", () => {
		const stays = entities.flatMap((e) => {
			const files = e.entity === "agent" && !e.parent ? filesOf(e.id) : null;
			return files?.kind === "stay" ? [files.why.kind] : [];
		});
		expect(new Set(stays)).toEqual(
			new Set(["container", "no_save", "branch", "working", "under_way"])
		);
		// The rest are there to try the words for.
		expect(new Set(REWIND_STAYS.map(({ kind }) => kind)).size).toBe(15);
		expect(new Set(REWIND_LEFT.map(({ kind }) => kind)).size).toBe(REWIND_LEFT.length);
	});

	it("puts back what you pick, and names what changed meanwhile", () => {
		const files = listsOf("agent-usage-popover");
		const all = mockRewound("agent-usage-popover", files, pickOf(files));
		expect(all.files).toMatchObject({ state: "done", put: files.back.count, waiting: 0 });
		const [one] = files.back.files;
		const [other] = files.ask.files;
		const some = mockRewound(
			"agent-usage-popover",
			files,
			pickOf(files, { except: [one!.id], also: [other!.id] })
		);
		expect(some.files.put).toBe(files.back.count - 1);
		expect(some.files.left.files).toEqual([{ path: other!.path, why: { kind: "changed" } }]);
		expect(() =>
			mockRewound("agent-usage-popover", files, { list: "old", back: true })
		).toThrow("too old");
		const undone = mockUndone(all.files, all.first);
		expect([undone.put, undone.left.count]).toEqual([files.back.count - 1, 1]);
	});

	it("stops halfway for one agent, and carries on", () => {
		const files = listsOf(CUT_SHORT_AGENT);
		const cut = mockRewound(CUT_SHORT_AGENT, files, pickOf(files)).files;
		expect(cut.state).toBe("cut_short");
		expect(cut.put + cut.waiting).toBe(files.back.count);
		expect(mockFinished(cut)).toMatchObject({ state: "done", put: files.back.count });
		expect(() => mockFinished(mockFinished(cut))).toThrow("nothing to carry on");
	});
});
