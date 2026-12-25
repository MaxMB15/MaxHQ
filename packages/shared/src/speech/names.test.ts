// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { ItemBody, TimelineItem } from "../bindings";
import { agent, entities, project, workspace } from "../test/build";
import { timelineItem } from "../timeline/build";
import { applySnapshot } from "../view/replica";
import { namesAround } from "./names";

const read = (path: string): ItemBody => ({ kind: "file_read", path, lines: null });
const change = (...paths: string[]): ItemBody => ({
	kind: "file_change",
	changes: paths.map((path) => ({
		path,
		old_path: null,
		op: "modify",
		additions: 1,
		deletions: 0,
		patch: null,
	})),
});
const items = (...bodies: ItemBody[]): TimelineItem[] =>
	bodies.map((body, ordinal) => timelineItem(body, { id: `i${ordinal}`, ordinal }));

describe("the names around an agent", () => {
	const here = applySnapshot({
		seq: 1,
		entities: entities({
			projects: [project("p1", "Comet")],
			workspaces: [workspace({ id: "w1", project: "p1" })],
		}),
	});

	it("gives its project, its branch and its files, the latest first and each once", () => {
		const names = namesAround(
			here,
			agent({ id: "a1", branch: "feat/seek-bar" }),
			items(read("src/a.ts"), change("src/b.ts", "src/a.ts"), read("src/c.ts"))
		);
		expect(names).toEqual(["Comet", "feat/seek-bar", "src/c.ts", "src/b.ts", "src/a.ts"]);
	});

	it("stops at enough files, and does without what isn't there", () => {
		const many = items(...Array.from({ length: 200 }, (_, n) => read(`f${n}.ts`)));
		expect(namesAround(here, agent({ id: "a1", workspace: "gone" }), many)).toHaveLength(60);
	});
});
