// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { LoopState, RunShape, RunSnapshot } from "../bindings";
import { mockRunSnapshot, nodeState } from "../data/mock-workflow";
import { NOW } from "../test/build";
import { GATES, REVIEW_LOOPS, REVIEW_SHAPE } from "../test/workflow";
import {
	arrowHead,
	barLabel,
	type Box,
	CARD,
	type CanvasEdge,
	type CanvasLayout,
	canvasBadge,
	columnLayout,
	dashOffsets,
	ELK_OPTIONS,
	type ElkGraph,
	elkGraph,
	forwardEdges,
	fromElk,
	type GroupBox,
	labelRoom,
	type LoopRoute,
	loopRoutes,
	type Point,
	timeline,
} from "./canvas";
import { badgeRect, type Rect } from "./lanes";

// Whether two rectangles don't overlap.
const apart = (a: Rect, b: Rect): boolean =>
	a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top;

const rectOf = (box: Box): Rect => ({
	left: box.x,
	right: box.x + box.width,
	top: box.y,
	bottom: box.y + box.height,
});

// A route's lines, as rectangles with no width or no height.
const linesOf = (points: readonly Point[]): Rect[] =>
	points.slice(1).map((p, k) => {
		const q = points[k]!;
		return {
			left: Math.min(p.x, q.x),
			right: Math.max(p.x, q.x),
			top: Math.min(p.y, q.y),
			bottom: Math.max(p.y, q.y),
		};
	});

// Whether a horizontal line and a vertical one cross away from their ends.
const crosses = (h: Rect, v: Rect): boolean =>
	h.left < v.left && v.left < h.right && v.top < h.top && h.top < v.bottom;

// About how wide the review run's group label runs at 11px: "Analysis
// gates" and its count, at about 6.4px a character, 6px apart.
const REVIEW_LABEL = ("Analysis gates".length + "5/5".length) * 6.4 + 6;

// The room left of a shape's first group's members, as ELK gets it.
const padLeft = (shape: RunShape): number => {
	const group = elkGraph(shape).children?.find((child) => child.id.startsWith("g:"));
	return Number(/left=(\d+)/.exec(group?.layoutOptions?.["elk.padding"] ?? "")?.[1]);
};

const SETTINGS = mockRunSnapshot(NOW, "t-20261101-example-settings");
const SYNC = mockRunSnapshot(NOW, "t-20261101-example-sync");

const nodesOf = (run: RunSnapshot) => new Map(run.nodes.map((node) => [node.id, node]));

const SMALL: RunShape = {
	nodes: [
		{ id: "a", label: "A", group: null, lane: null, host: null },
		{ id: "b", label: "B", group: "g", lane: null, host: null },
		{ id: "c", label: "C", group: "g", lane: null, host: null },
		{ id: "d", label: "D", group: null, lane: null, host: null },
	],
	edges: [
		{ from: "a", to: "b" },
		{ from: "a", to: "c" },
		{ from: "b", to: "d" },
		{ from: "c", to: "d" },
		{ from: "d", to: "a" },
		{ from: "a", to: "b" },
		{ from: "a", to: "gone" },
	],
	groups: [{ id: "g", label: "Checks", collapsed: false }],
	hash: "small",
};

const loop = (from: string, to: string, count: number, budget: number | null = 3): LoopState => ({
	from,
	to,
	label: null,
	count,
	budget,
});

describe("forwardEdges", () => {
	it("keeps each edge that points forward once, and drops loops and unknown ends", () => {
		expect(forwardEdges(SMALL)).toEqual([
			{ from: "a", to: "b" },
			{ from: "a", to: "c" },
			{ from: "b", to: "d" },
			{ from: "c", to: "d" },
		]);
	});
});

describe("elkGraph", () => {
	it("lays out with the canvas options, groups as boxes around their members", () => {
		const graph = elkGraph(SMALL);
		expect(graph.layoutOptions).toBe(ELK_OPTIONS);
		expect(ELK_OPTIONS).toMatchObject({
			"elk.algorithm": "layered",
			"elk.direction": "DOWN",
			"elk.hierarchyHandling": "INCLUDE_CHILDREN",
			"elk.layered.considerModelOrder.strategy": "NODES_AND_EDGES",
			"elk.edgeRouting": "ORTHOGONAL",
			"elk.layered.nodePlacement.strategy": "NETWORK_SIMPLEX",
		});
		expect(ELK_OPTIONS).not.toHaveProperty("elk.layered.mergeEdges");
		expect(graph.children?.map((child) => child.id)).toEqual(["n:a", "g:g", "n:d"]);
		expect(graph.children?.[1]?.children).toEqual([
			{ id: "n:b", ...CARD },
			{ id: "n:c", ...CARD },
		]);
	});

	it("bundles a fan out from one port and a fan in to one port", () => {
		const graph = elkGraph(SMALL);
		expect(graph.edges?.map((edge) => [edge.sources[0], edge.targets[0]])).toEqual([
			["n:a:out", "n:b"],
			["n:a:out", "n:c"],
			["n:b", "n:d:in"],
			["n:c", "n:d:in"],
		]);
		expect(graph.children?.[0]).toMatchObject({
			layoutOptions: { "elk.portConstraints": "FIXED_SIDE" },
			ports: [{ id: "n:a:out", layoutOptions: { "elk.port.side": "SOUTH" } }],
		});
		expect(graph.children?.[2]?.ports).toEqual([
			{ id: "n:d:in", layoutOptions: { "elk.port.side": "NORTH" } },
		]);
	});

	it("keeps an edge out of a fan in when it leaves a fan out, so the two never share a line", () => {
		const node = (id: string) => ({ id, label: id, group: null, lane: null, host: null });
		const cross: RunShape = {
			nodes: ["a1", "a2", "b1", "b2"].map(node),
			edges: [
				{ from: "a1", to: "b1" },
				{ from: "a1", to: "b2" },
				{ from: "a2", to: "b2" },
			],
			groups: [],
			hash: "cross",
		};
		expect(elkGraph(cross).edges?.map((edge) => [edge.sources[0], edge.targets[0]])).toEqual([
			["n:a1:out", "n:b1"],
			["n:a1:out", "n:b2"],
			["n:a2", "n:b2"],
		]);
	});

	it("fans the review run out to its gates and back in", () => {
		const edges = elkGraph(REVIEW_SHAPE).edges ?? [];
		const byEnds = new Map(
			forwardEdges(REVIEW_SHAPE).map(({ from, to }, i) => [`${from}->${to}`, edges[i]])
		);
		const ends = (from: string, to: string) => byEnds.get(`${from}->${to}`);
		for (const gate of GATES) {
			expect(ends("quality", gate)).toMatchObject({
				sources: ["n:quality:out"],
				targets: [`n:${gate}`],
			});
			expect(ends(gate, "integrate")).toMatchObject({
				sources: [`n:${gate}`],
				targets: ["n:integrate:in"],
			});
		}
		expect(ends("plan", "implement")).toMatchObject({
			sources: ["n:plan"],
			targets: ["n:implement"],
		});
	});

	it("pads a group's left so the edge down into its first member passes right of the label", () => {
		// "Checks" ends left of the first member's middle as it is.
		expect(padLeft(SMALL)).toBe(12);
		const left = padLeft(REVIEW_SHAPE);
		expect(left).toBeGreaterThan(12);
		// The first gate's middle, less the gap the label keeps, is past the label.
		expect(left + CARD.width / 2 - 8).toBeGreaterThanOrEqual(12 + REVIEW_LABEL);
	});

	it("pads a long label's group by half a card at most, and cuts the label short instead", () => {
		const long: RunShape = {
			...SMALL,
			groups: [{ id: "g", label: "Checks ".repeat(10), collapsed: false }],
		};
		expect(padLeft(long)).toBe(12 + CARD.width / 2);
	});
});

describe("fromElk", () => {
	it("reads boxes and routes back by node id", () => {
		const laid: ElkGraph = {
			id: "root",
			children: [
				{ id: "n:a", x: 100, y: 0, ...CARD },
				{
					id: "g:g",
					x: 0,
					y: 100,
					width: 450,
					height: 100,
					children: [
						{ id: "n:b", x: 12, y: 130, ...CARD },
						{ id: "n:c", x: 238, y: 130, ...CARD },
					],
				},
				{ id: "n:d", x: 100, y: 260, ...CARD },
			],
			edges: [
				{
					id: "e0",
					sources: ["n:a"],
					targets: ["n:b"],
					sections: [
						{
							startPoint: { x: 200, y: 56 },
							bendPoints: [
								{ x: 200, y: 80 },
								{ x: 112, y: 80 },
							],
							endPoint: { x: 112, y: 130 },
						},
					],
				},
			],
		};
		const layout = fromElk(SMALL, laid);
		expect(layout.hash).toBe("small");
		expect(layout.nodes.get("c")).toEqual({ x: 238, y: 130, ...CARD });
		expect(layout.groups).toEqual([
			{
				id: "g",
				label: "Checks",
				members: ["b", "c"],
				x: 0,
				y: 100,
				width: 450,
				height: 100,
			},
		]);
		expect(layout.edges[0]?.points).toHaveLength(4);
		// An edge ELK left unrouted goes straight down.
		expect(layout.edges[1]?.points).toEqual([
			{ x: 200, y: 56 },
			{ x: 338, y: 130 },
		]);
	});
});

describe("columnLayout", () => {
	it("stacks every node top down, in order, with groups boxed", () => {
		const layout = columnLayout(SMALL);
		const ys = SMALL.nodes.map((node) => layout.nodes.get(node.id)!.y);
		expect(ys).toEqual([...ys].sort((a, b) => a - b));
		const [group] = layout.groups;
		expect(group?.members).toEqual(["b", "c"]);
		const b = layout.nodes.get("b")!;
		const c = layout.nodes.get("c")!;
		expect(b.y).toBeGreaterThan(group!.y);
		expect(c.y + c.height).toBeLessThan(group!.y + group!.height);
		expect(layout.nodes.get("d")!.y).toBeGreaterThan(group!.y + group!.height);
		expect(layout.edges).toHaveLength(4);
	});

	it("lays out the omitted nodes too, so it depends on the shape alone", () => {
		expect(columnLayout(SETTINGS.shape).nodes.size).toBe(SETTINGS.shape.nodes.length);
	});

	it("lines every card up right of a group's label, as ELK pads it", () => {
		const layout = columnLayout(REVIEW_SHAPE);
		const [group] = layout.groups;
		const first = layout.nodes.get(GATES[0])!;
		expect(new Set([...layout.nodes.values()].map((box) => box.x))).toEqual(new Set([first.x]));
		expect(first.x - group!.x).toBe(padLeft(REVIEW_SHAPE));
		expect(group!.x + group!.width).toBe(first.x + CARD.width + 12);
		expect(labelRoom(group!, layout.edges)).toBeGreaterThanOrEqual(REVIEW_LABEL);
	});
});

describe("labelRoom", () => {
	const group: GroupBox = {
		id: "g",
		label: "Checks",
		members: ["b", "c"],
		x: 0,
		y: 100,
		width: 450,
		height: 100,
	};
	const edge = (...points: Point[]): CanvasEdge => ({ id: "e", from: "a", to: "b", points });

	it("runs the label up to the first edge that crosses the header, less a gap", () => {
		const into = edge(
			{ x: 200, y: 56 },
			{ x: 200, y: 80 },
			{ x: 112, y: 80 },
			{ x: 112, y: 130 }
		);
		const further = edge({ x: 300, y: 56 }, { x: 300, y: 130 });
		expect(labelRoom(group, [further, into])).toBe(112 - 8 - 12);
	});

	it("takes the whole header when no edge crosses it right of where the label starts", () => {
		const left = edge({ x: 6, y: 56 }, { x: 6, y: 300 });
		const above = edge({ x: 100, y: 0 }, { x: 100, y: 100 });
		const below = edge({ x: 100, y: 140 }, { x: 100, y: 180 });
		expect(labelRoom(group, [left, above, below])).toBe(450 - 24);
	});

	it("leaves no room when an edge runs along the header from its left", () => {
		expect(labelRoom(group, [edge({ x: 0, y: 110 }, { x: 300, y: 110 })])).toBe(0);
	});
});

describe("loopRoutes", () => {
	const layout = columnLayout(SMALL);
	const right = Math.max(...layout.groups.map((g) => g.x + g.width));
	const laneOf = (route: LoopRoute) => route.points[1]!.x;

	it("draws loops that ran on lanes of their own, the one inside nearest", () => {
		const routes = loopRoutes(
			layout,
			[loop("d", "a", 2), loop("c", "b", 1), loop("d", "b", 0)],
			false
		);
		expect(routes.map((r) => `${r.loop.from}-${r.loop.to}`)).toEqual(["d-a", "c-b"]);
		expect(laneOf(routes[1]!)).toBeGreaterThan(right);
		expect(laneOf(routes[0]!)).toBeGreaterThan(laneOf(routes[1]!));
		expect(routes[0]).toMatchObject({ tone: "warn", text: "2/3", badge: canvasBadge("2/3") });
	});

	it("sizes a counter to its text", () => {
		expect(canvasBadge("4").width).toBeLessThan(canvasBadge("1/3").width);
		expect(canvasBadge("12/20").width).toBeGreaterThan(canvasBadge("1/3").width);
	});

	it("keeps the review run's loops apart, each counter on its own lane", () => {
		const review = columnLayout(REVIEW_SHAPE);
		const routes = loopRoutes(review, REVIEW_LOOPS, false);
		expect(routes.map((r) => r.text)).toEqual(["4", "1/3", "1/3"]);
		const lanes = routes.map(laneOf);
		expect(new Set(lanes).size).toBe(3);
		// validate to integrate sits inside ci to integrate.
		expect(lanes[2]).toBeGreaterThan(lanes[1]!);
		const boxes = [...review.nodes.values(), ...review.groups];
		const widest = Math.max(...boxes.map((box) => box.x + box.width));
		for (const route of routes) {
			expect(route.label.x).toBe(laneOf(route));
			const rect = badgeRect(route.label, route.badge);
			expect(rect.left).toBeGreaterThan(widest);
			for (const other of routes) {
				if (other !== route)
					expect(apart(rect, badgeRect(other.label, other.badge))).toBe(true);
			}
		}
	});

	it("dashes a fan in's edges in step where they meet, and others from their start", () => {
		const end = { x: 100, y: 100 };
		const edge = (id: string, points: Point[]) => ({ id, from: id, to: "z", points });
		const offsets = dashOffsets(
			[
				edge("a", [{ x: 0, y: 0 }, { x: 0, y: 50 }, { x: 100, y: 50 }, end]),
				edge("b", [{ x: 100, y: 0 }, end]),
				edge("c", [
					{ x: 300, y: 0 },
					{ x: 300, y: 31 },
				]),
			],
			6
		);
		// 200 and 100 long: each one's dashes land in step at the shared end.
		expect((200 + offsets.get("a")!) % 6).toBe(0);
		expect((100 + offsets.get("b")!) % 6).toBe(0);
		expect(offsets.get("c")).toBe(0);
	});

	it("draws loops that haven't run, quiet, when asked", () => {
		const routes = loopRoutes(layout, [loop("d", "b", 0)], true);
		expect(routes).toHaveLength(1);
		expect(routes[0]).toMatchObject({ possible: true, tone: "neutral" });
	});

	it("goes back to a group's box, and around one node for a loop on itself", () => {
		const routes = loopRoutes(layout, [loop("d", "g", 1), loop("a", "a", 1)], false);
		const toGroup = routes.find((r) => r.loop.to === "g");
		const self = routes.find((r) => r.loop.to === "a");
		const group = layout.groups[0]!;
		expect(toGroup!.points.at(-1)).toEqual({
			x: group.x + group.width,
			y: group.y + group.height / 2,
		});
		const a = layout.nodes.get("a")!;
		expect(self!.points[0]!.y).toBeGreaterThan(self!.points.at(-1)!.y);
		expect(self!.points[0]!.x).toBe(a.x + a.width);
	});

	// A group laid out as ELK does it, its members side by side, under a
	// card and over another.
	const rowNodes = new Map<string, Box>([
		["a", { x: 238, y: 0, ...CARD }],
		["b", { x: 12, y: 126, ...CARD }],
		["c", { x: 238, y: 126, ...CARD }],
		["e", { x: 464, y: 126, ...CARD }],
		["d", { x: 238, y: 264, ...CARD }],
	]);
	const ROW: CanvasLayout = {
		hash: "row",
		nodes: rowNodes,
		groups: [
			{
				id: "g",
				label: "Checks",
				members: ["b", "c", "e"],
				x: 0,
				y: 96,
				width: 676,
				height: 98,
			},
		],
		edges: ["b", "c", "e"].flatMap((member): CanvasEdge[] => {
			const box = rowNodes.get(member)!;
			const middle = box.x + CARD.width / 2;
			return [
				{
					id: `a->${member}`,
					from: "a",
					to: member,
					points: [
						{ x: 338, y: 56 },
						{ x: middle, y: box.y },
					],
				},
				{
					id: `${member}->d`,
					from: member,
					to: "d",
					points: [
						{ x: middle, y: box.y + box.height },
						{ x: 338, y: 264 },
					],
				},
			];
		}),
	};
	const cards = [...rowNodes.values()].map(rectOf);

	it("comes up into a group's member from below, clear of the members beside it", () => {
		const routes = loopRoutes(
			ROW,
			[loop("d", "b", 1), loop("d", "c", 1), loop("d", "g", 1)],
			false
		);
		const [toB, toC, toGroup] = routes;
		const b = rowNodes.get("b")!;
		const c = rowNodes.get("c")!;
		const group = ROW.groups[0]!;
		for (const [route, card] of [
			[toB!, b],
			[toC!, c],
		] as const) {
			const end = route.points.at(-1)!;
			expect(end).toEqual({ x: card.x + card.width * 0.75, y: card.y + card.height });
			// It comes up into the card from a channel in the group's room below it.
			const channel = route.points.at(-2)!;
			expect(channel.x).toBe(end.x);
			expect(channel.y).toBeGreaterThan(end.y);
			expect(channel.y).toBeLessThan(group.y + group.height);
			expect(arrowHead(route.points)).toBe(
				`M ${end.x - 3} ${end.y + 5} L ${end.x} ${end.y} L ${end.x + 3} ${end.y + 5}`
			);
		}
		// The leftmost runs deepest, so neither channel crosses the way up to the other.
		expect(toB!.points.at(-2)!.y).toBeGreaterThan(toC!.points.at(-2)!.y);
		// A group's box has nothing beside it, so a loop still comes back into its side.
		expect(toGroup!.points.at(-1)).toEqual({
			x: group.x + group.width,
			y: group.y + group.height / 2,
		});
		for (const route of routes) {
			for (const line of linesOf(route.points)) {
				for (const card of cards) expect(apart(line, card)).toBe(true);
			}
			for (const other of routes) {
				if (other === route) continue;
				for (const h of linesOf(route.points)) {
					for (const v of linesOf(other.points)) expect(crosses(h, v)).toBe(false);
				}
			}
		}
	});

	it("leaves a group's member from below when others sit right of it", () => {
		const [route] = loopRoutes(ROW, [loop("b", "a", 1)], false);
		const b = rowNodes.get("b")!;
		const [start, channel] = route!.points;
		expect(start).toEqual({ x: b.x + b.width * 0.75, y: b.y + b.height });
		expect(channel).toEqual({ x: start!.x, y: b.y + b.height + 6 });
		for (const line of linesOf(route!.points)) {
			for (const card of cards) expect(apart(line, card)).toBe(true);
		}
	});

	it("points the arrowhead the way the last line runs", () => {
		const left = [
			{ x: 20, y: 0 },
			{ x: 10, y: 0 },
		];
		expect(arrowHead(left)).toBe("M 15 3 L 10 0 L 15 -3");
		const up = [
			{ x: 10, y: 20 },
			{ x: 10, y: 10 },
		];
		expect(arrowHead(up)).toBe("M 7 15 L 10 10 L 13 15");
	});

	it("draws the mock run's loops that ran", () => {
		const routes = loopRoutes(columnLayout(SYNC.shape), SYNC.loops, false);
		expect(routes.length).toBe(SYNC.loops.filter((l) => l.count > 0).length);
	});
});

describe("timeline", () => {
	it("has a row per node the run doesn't leave out, a bar per attempt", () => {
		const line = timeline(SYNC.shape, nodesOf(SYNC), NOW);
		const omitted = SYNC.nodes.filter((n) => n.status === "omitted").length;
		expect(line.rows).toHaveLength(SYNC.shape.nodes.length - omitted);
		const implement = line.rows.find((row) => row.node.id === "implement")!;
		const state = SYNC.nodes.find((n) => n.id === "implement")!;
		expect(implement.bars).toHaveLength(state.attempts.length);
		expect(line.start).toBeLessThanOrEqual(line.end);
		expect(line.end).toBeLessThanOrEqual(NOW);
	});

	it("hatches a node that waits on you from when the wait began", () => {
		const line = timeline(SETTINGS.shape, nodesOf(SETTINGS), NOW);
		const approve = line.rows.find((row) => row.node.id === "approve")!;
		const open = SETTINGS.nodes.find((n) => n.id === "approve")!.attempts.at(-1)!;
		expect(open.waiting_since).toBeGreaterThan(open.start);
		expect(approve.bars.at(-1)).toMatchObject({
			running: true,
			waitFrom: open.waiting_since,
			end: NOW,
		});
		expect(line.missing).toEqual([]);
	});

	it("hatches the whole open attempt and says so when the run doesn't say since when", () => {
		const state = {
			...nodeState("a", { status: "waiting_human" }),
			attempts: [{ start: NOW - 50, end: null, end_status: null, agent: null }],
		};
		const line = timeline(SMALL, new Map([["a", state]]), NOW);
		expect(line.rows[0]?.bars[0]).toMatchObject({
			running: true,
			waitFrom: NOW - 50,
			end: NOW,
		});
		expect(line.missing).toHaveLength(1);
		expect(line.missing[0]).toMatch(/doesn't say since when, so its whole open attempt/);
	});

	it("says when a node waits on you with no attempt to hatch", () => {
		const waiting = nodeState("a", { status: "waiting_human" });
		const line = timeline(SMALL, new Map([["a", { ...waiting, attempts: [] }]]), NOW);
		expect(line.rows[0]?.bars).toEqual([]);
		expect(line.missing[0]).toMatch(/has no times for it/);
		expect(line).toMatchObject({ start: NOW, end: NOW });
	});

	it("ends a closed attempt where it ended, with how it ended", () => {
		const state = {
			...nodeState("a", { status: "done" }),
			attempts: [
				{ start: NOW - 50, end: NOW - 20, end_status: "failed" as const, agent: null },
			],
		};
		const line = timeline(SMALL, new Map([["a", state]]), NOW);
		expect(line.rows[0]?.bars[0]).toMatchObject({
			start: NOW - 50,
			end: NOW - 20,
			status: "failed",
			waitFrom: null,
		});
		expect(line).toMatchObject({ start: NOW - 50, end: NOW - 20 });
	});
});

describe("barLabel", () => {
	const bar = {
		start: NOW - 72_000,
		end: NOW,
		running: false,
		status: "failed" as const,
		waitFrom: null,
		agent: null,
	};

	it("says the try, how it went and how long it took", () => {
		expect(barLabel(bar, 1)).toBe("Try 2, Failed, 1 min 12 s");
	});

	it("says a running try isn't over and that a try with an agent opens it", () => {
		expect(barLabel({ ...bar, running: true, status: "busy", agent: "agent-a" }, 0)).toBe(
			"Try 1, Running, 1 min 12 s so far, opens its agent"
		);
	});
});
