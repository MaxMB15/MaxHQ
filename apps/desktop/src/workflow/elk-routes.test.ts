// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The review run laid out by ELK itself, for what only its routing shows:
// where the edges into a group cross the group's header, and where a loop
// into one of its members runs past the members beside it.

import ELK from "elkjs/lib/elk.bundled.js";
import { beforeAll, describe, expect, it } from "vitest";

import type { LoopState } from "@maxhq/shared/bindings";
import {
	type CanvasLayout,
	type ElkGraph,
	elkGraph,
	fromElk,
	labelRoom,
	loopRoutes,
	type Point,
} from "@maxhq/shared/workflow/canvas";
import { GATES, REVIEW_LOOPS, REVIEW_SHAPE } from "@maxhq/shared/test/workflow";

let layout: CanvasLayout;

beforeAll(async () => {
	const graph = elkGraph(REVIEW_SHAPE);
	const elk = new ELK();
	const laid = await elk.layout(graph as Parameters<typeof elk.layout>[0]);
	layout = fromElk(REVIEW_SHAPE, laid as ElkGraph);
});

// Whether a line runs through a card, rather than to its edge.
const through = (
	p: Point,
	q: Point,
	card: { x: number; y: number; width: number; height: number }
) =>
	Math.max(p.x, q.x) > card.x &&
	Math.min(p.x, q.x) < card.x + card.width &&
	Math.max(p.y, q.y) > card.y &&
	Math.min(p.y, q.y) < card.y + card.height;

describe("the review run's layout", () => {
	it("keeps the edges into the gates right of the group's label", () => {
		const group = layout.groups.find((g) => g.id === "gates")!;
		// "Analysis gates" and its count at 11px: about 6.4px a character, 6px apart.
		const label = ("Analysis gates".length + "5/5".length) * 6.4 + 6;
		expect(labelRoom(group, layout.edges)).toBeGreaterThanOrEqual(label);
	});

	it("brings a loop into a gate up from below, clear of the gates beside it", () => {
		const security: LoopState = {
			from: "integrate",
			to: "security",
			label: null,
			count: 2,
			budget: 3,
		};
		const routes = loopRoutes(layout, [...REVIEW_LOOPS, security], false);
		const into = routes.find((route) => route.loop.to === "security")!;
		const card = layout.nodes.get("security")!;
		const end = into.points.at(-1)!;
		expect(end.y).toBe(card.y + card.height);
		expect(end.x).toBeGreaterThan(card.x);
		expect(end.x).toBeLessThan(card.x + card.width);
		const group = layout.groups.find((g) => g.id === "gates")!;
		expect(into.points.at(-2)!.y).toBeLessThan(group.y + group.height);
		for (const route of routes) {
			route.points.slice(1).forEach((p, k) => {
				for (const box of layout.nodes.values())
					expect(through(route.points[k]!, p, box)).toBe(false);
			});
		}
		// The gates sit side by side, which is what sends it under.
		const ys = new Set(GATES.map((gate) => layout.nodes.get(gate)!.y));
		expect(ys.size).toBe(1);
	});
});
