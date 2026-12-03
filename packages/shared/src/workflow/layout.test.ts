// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { RunSnapshot } from "../bindings";
import { mockRunSnapshot, nodeState } from "../data/mock-workflow";
import { NOW } from "../test/build";
import { REVIEW_LOOPS, REVIEW_SHAPE } from "../test/workflow";
import { badgeRect } from "./lanes";
import {
	type GutterLoop,
	groupStatus,
	gutterLoops,
	holdsAgent,
	loopArcs,
	loopCount,
	loopTone,
	nodeAgent,
	openAtFirst,
	rowOf,
	tabRows,
} from "./layout";

// Ui work with the mockup aside, one without it, and one after loops.
const SETTINGS = mockRunSnapshot(NOW, "t-20261101-example-settings");
const FILTERS = mockRunSnapshot(NOW, "t-20261101-example-filters");
const SYNC = mockRunSnapshot(NOW, "t-20261101-example-sync");

const rowsOf = (run: RunSnapshot, open: ReadonlySet<string> = openAtFirst(run.shape)) => {
	const status = new Map(run.nodes.map((node) => [node.id, node.status]));
	return tabRows(run.shape, (id) => status.get(id), open);
};

const ids = (run: RunSnapshot, open?: ReadonlySet<string>) =>
	rowsOf(run, open).map((row) =>
		row.kind === "node" ? `${row.node.id}@${row.lane}${row.grouped ? "g" : ""}` : `[${row.id}]`
	);

const TAIL = ["verify@0", "integrate@0", "review@0", "ci@0"];

describe("tabRows", () => {
	it("folds a group into its first member's place and puts laned nodes aside", () => {
		expect(ids(SETTINGS)).toEqual([
			"research@0",
			"design@0",
			"mockup@1",
			"approve@0",
			"implement@0",
			"[analysis]",
			...TAIL,
		]);
	});

	it("leaves omitted nodes out", () => {
		expect(ids(FILTERS)).not.toContain("mockup@1");
		expect(ids(FILTERS)).toHaveLength(9);
	});

	it("lists an open group's members after its row, bracketed", () => {
		expect(ids(FILTERS, new Set(["analysis"]))).toEqual([
			"research@0",
			"design@0",
			"approve@0",
			"implement@0",
			"[analysis]",
			"testing@0g",
			"security@0g",
			"a11y@0g",
			"chaos@0g",
			"perf@0g",
			...TAIL,
		]);
	});

	it("opens at first the groups the workflow doesn't fold", () => {
		expect(openAtFirst(SETTINGS.shape)).toEqual(new Set());
		const groups = SETTINGS.shape.groups.map((group) => ({ ...group, collapsed: false }));
		expect(openAtFirst({ ...SETTINGS.shape, groups })).toEqual(new Set(["analysis"]));
	});

	it("places a node on its folded group's row", () => {
		expect(rowOf(rowsOf(SETTINGS), "security")).toBe(5);
		expect(rowOf(rowsOf(FILTERS), "mockup")).toBe(-1);
	});

	it("places a group's own id on its row, folded or open", () => {
		expect(rowOf(rowsOf(SETTINGS), "analysis")).toBe(5);
		expect(rowOf(rowsOf(FILTERS, new Set(["analysis"])), "analysis")).toBe(4);
	});
});

describe("groupStatus", () => {
	it("shows the most pressing member, and done once all are settled", () => {
		expect(groupStatus(["done", "busy", "failed"])).toBe("failed");
		expect(groupStatus(["done", "waiting_human", "failed"])).toBe("waiting_human");
		expect(groupStatus(["done", "skipped"])).toBe("done");
		expect(groupStatus(["skipped"])).toBe("skipped");
	});
});

describe("loops", () => {
	const loop = { from: "approve", to: "mockup", label: null, count: 1, budget: 3 };

	it("turns amber on the last allowed loop and red once spent", () => {
		expect(loopTone(loop)).toBe("info");
		expect(loopTone({ ...loop, count: 2 })).toBe("warn");
		expect(loopTone({ ...loop, count: 3 })).toBe("bad");
		expect(loopTone({ ...loop, budget: null, count: 9 })).toBe("info");
	});

	it("counts against the budget when there is one", () => {
		expect(loopCount(loop)).toBe("1/3");
		expect(loopCount({ ...loop, budget: null })).toBe("1");
	});

	it("draws each loop that ran from the row it went back from up to the one it went to", () => {
		expect(loopArcs(rowsOf(SETTINGS), SETTINGS.loops)).toEqual([
			{ loop: SETTINGS.loops[0], from: 3, to: 2, tone: "info" },
		]);
		expect(
			loopArcs(rowsOf(SYNC), SYNC.loops).map(({ from, to, tone }) => [from, to, tone])
		).toEqual([
			[6, 3, "warn"],
			[5, 3, "info"],
			[8, 3, "info"],
		]);
	});

	it("leaves out a loop that hasn't run, or one inside one folded row", () => {
		const rows = rowsOf(SETTINGS);
		expect(loopArcs(rows, [{ ...loop, count: 0 }])).toEqual([]);
		expect(loopArcs(rows, [{ ...loop, from: "testing", to: "security" }])).toEqual([]);
	});
});

describe("gutterLoops", () => {
	const ROW = 36;
	const reviewRows = tabRows(REVIEW_SHAPE, () => "done", new Set());
	const review = gutterLoops(loopArcs(reviewRows, REVIEW_LOOPS), ROW);
	const lane = (loop: GutterLoop) => loop.points[1]!.x;

	it("draws the loop back to a folded group from its row", () => {
		expect(review.loops.map(({ from, to }) => [from, to])).toEqual([
			[8, 7],
			[9, 8],
			[12, 8],
		]);
	});

	it("keeps the narrowest gutter for one loop with a short counter, or none", () => {
		expect(gutterLoops([], ROW)).toEqual({ loops: [], width: 24 });
		const one = gutterLoops(loopArcs(reviewRows, REVIEW_LOOPS.slice(0, 1)), ROW);
		expect(one.width).toBe(24);
		expect(lane(one.loops[0]!)).toBe(12);
		// A longer counter widens it just enough.
		const wide = gutterLoops(loopArcs(reviewRows, REVIEW_LOOPS.slice(1, 2)), ROW);
		const [loop] = wide.loops;
		expect(wide.width).toBe(Math.ceil(loop!.label.x + loop!.badge.width / 2 + 3));
	});

	it("widens for loops that share rows, each on its own lane, the one inside nearest", () => {
		const lanes = review.loops.map(lane);
		expect(new Set(lanes).size).toBe(3);
		// validate to integrate sits inside ci to integrate.
		expect(lanes[1]).toBeLessThan(lanes[2]!);
		const outer = Math.max(...review.loops.map((loop) => loop.label.x + loop.badge.width / 2));
		expect(review.width).toBeGreaterThan(outer);
		expect(review.width).toBeGreaterThan(gutterLoops(review.loops.slice(0, 1), ROW).width);
	});

	it("puts each counter on its own lane, within its loop's rows, clear of the others", () => {
		for (const loop of review.loops) {
			expect(loop.label.x).toBe(lane(loop));
			const ys = [loop.points[1]!.y, loop.points[2]!.y];
			expect(loop.label.y).toBeGreaterThanOrEqual(Math.min(...ys));
			expect(loop.label.y).toBeLessThanOrEqual(Math.max(...ys));
			const rect = badgeRect(loop.label, loop.badge);
			for (const other of review.loops) {
				if (other === loop) continue;
				const theirs = badgeRect(other.label, other.badge);
				const apart =
					rect.right <= theirs.left ||
					theirs.right <= rect.left ||
					rect.bottom <= theirs.top ||
					theirs.bottom <= rect.top;
				expect(apart).toBe(true);
			}
		}
	});

	it("leaves a loop's ends inside its rows", () => {
		for (const loop of review.loops) {
			const [start, , , end] = loop.points;
			expect(Math.floor(start!.y / ROW)).toBe(loop.from);
			expect(Math.floor(end!.y / ROW)).toBe(loop.to);
			expect(start!.x).toBe(0);
			expect(end!.x).toBe(0);
		}
	});
});

describe("nodeAgent", () => {
	const attempt = { start: 1, end: null, end_status: null, agent: null };
	const node = (id: string) => SETTINGS.nodes.find((each) => each.id === id)!;

	it("opens the latest attempt with an agent, then the last bound one", () => {
		expect(nodeAgent(node("mockup"), "agent-lead")).toBe("agent-ex-mockup");
		const build = nodeState("build", {
			status: "busy",
			attempts: [
				{ ...attempt, agent: "agent-a" },
				{ ...attempt, agent: null },
			],
			agents: ["agent-a", "agent-b"],
		});
		expect(nodeAgent(build, "agent-lead")).toBe("agent-a");
		expect(nodeAgent({ ...build, attempts: [] }, "agent-lead")).toBe("agent-b");
	});

	it("opens the orchestrator only while a node with no agent is under way", () => {
		expect(nodeAgent(node("approve"), "agent-lead")).toBe("agent-lead");
		expect(nodeAgent(node("research"), "agent-lead")).toBeNull();
		expect(nodeAgent(nodeState("gate", { status: "busy" }), null)).toBeNull();
	});
});

describe("holdsAgent", () => {
	it("matches a node bound to the agent or with an attempt by it", () => {
		const node = nodeState("build", {
			status: "done",
			agents: ["agent-a"],
			attempts: [{ start: 1, end: 2, end_status: "failed", agent: "agent-b" }],
		});
		expect(holdsAgent(node, "agent-a")).toBe(true);
		expect(holdsAgent(node, "agent-b")).toBe(true);
		expect(holdsAgent(node, "agent-c")).toBe(false);
		expect(holdsAgent(node, null)).toBe(false);
	});
});
