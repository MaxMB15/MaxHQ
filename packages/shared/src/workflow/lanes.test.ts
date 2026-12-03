// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import {
	badgeRect,
	laneXs,
	type LoopEnd,
	type LoopPath,
	type LoopPlan,
	type Point,
	type Rect,
	routeLoops,
} from "./lanes";

const ROW = 40;
const SPACING = { step: 20, port: 8, inset: 6 } as const;
const BADGE = { width: 24, height: 14 } as const;

// A loop from one row back to another, with rows 40 high and their right edge at 0.
const plan = (from: number, to: number, base = 20): LoopPlan => {
	const end = (row: number) => ({
		key: `${row}`,
		top: row * ROW,
		bottom: (row + 1) * ROW,
		right: 0,
	});
	return { from: end(from), to: end(to), base, badge: BADGE };
};

const apart = (a: Rect, b: Rect): boolean =>
	a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top;

// A loop's three lines, as rectangles with no width or no height.
const linesOf = (path: LoopPath): Rect[] =>
	path.points.slice(1).map((p, k) => {
		const q = path.points[k]!;
		return {
			left: Math.min(p.x, q.x),
			right: Math.max(p.x, q.x),
			top: Math.min(p.y, q.y),
			bottom: Math.max(p.y, q.y),
		};
	});

// Whether a horizontal and a vertical segment cross away from their ends.
const crosses = (h: [Point, Point], v: [Point, Point]): boolean => {
	const [left, right] = [Math.min(h[0].x, h[1].x), Math.max(h[0].x, h[1].x)];
	const [top, bottom] = [Math.min(v[0].y, v[1].y), Math.max(v[0].y, v[1].y)];
	return left < v[0].x && v[0].x < right && top < h[0].y && h[0].y < bottom;
};

// A box in a row with others right of it, 100 wide with its right edge at
// `right`: its loops come up from below, 6 under it.
const beside = (row: number, key: string, right: number): LoopEnd => ({
	key,
	top: row * ROW,
	bottom: (row + 1) * ROW,
	right,
	under: { x: right - 25, y: (row + 1) * ROW + 6 },
});

const pairsOf = (path: LoopPath): [Point, Point][] =>
	path.points.slice(1).map((p, k) => [path.points[k]!, p]);

// Whether any line of one loop crosses any line of another.
const anyLineCrossing = (paths: readonly LoopPath[]): boolean =>
	paths.some((a, i) =>
		paths.some(
			(b, j) => i !== j && pairsOf(a).some((h) => pairsOf(b).some((v) => crosses(h, v)))
		)
	);

// Whether any loop's line out or back crosses another loop's lane.
const anyCrossing = (paths: readonly LoopPath[]): boolean =>
	paths.some((a, i) =>
		paths.some((b, j) => {
			if (i === j) return false;
			const [p0, p1, p2, p3] = a.points as [Point, Point, Point, Point];
			const lane: [Point, Point] = [b.points[1]!, b.points[2]!];
			return crosses([p0, p1], lane) || crosses([p2, p3], lane);
		})
	);

describe("laneXs", () => {
	it("gives loops that share rows lanes apart", () => {
		expect(laneXs([plan(3, 1), plan(4, 2)], 20)).toEqual([20, 40]);
	});

	it("nests by span, the shortest nearest the boxes", () => {
		// Listed outside in, still placed inside out.
		expect(laneXs([plan(9, 0), plan(6, 2), plan(4, 3)], 20)).toEqual([60, 40, 20]);
	});

	it("lets loops on rows apart share a lane", () => {
		expect(laneXs([plan(2, 0), plan(6, 4)], 20)).toEqual([20, 20]);
	});

	it("keeps each lane at least at its own base", () => {
		expect(laneXs([plan(2, 1, 100), plan(3, 1, 20)], 20)).toEqual([100, 120]);
	});
});

describe("routeLoops", () => {
	it("routes out of the box, along the lane and back in", () => {
		const [path] = routeLoops([plan(3, 1)], SPACING);
		expect(path!.points).toEqual([
			{ x: 0, y: 3.5 * ROW },
			{ x: 20, y: 3.5 * ROW },
			{ x: 20, y: 1.5 * ROW },
			{ x: 0, y: 1.5 * ROW },
		]);
		expect(path!.label).toEqual({ x: 20, y: 2.5 * ROW });
	});

	it("spreads the ends on one box so no line crosses another loop's lane", () => {
		// Two loops come back to row 2 and one leaves it, as in a review run.
		const paths = routeLoops([plan(2, 1), plan(3, 2), plan(6, 2)], SPACING);
		const ys = [paths[0]!.points[0]!.y, paths[1]!.points[3]!.y, paths[2]!.points[3]!.y];
		expect(new Set(ys).size).toBe(3);
		for (const y of ys) {
			expect(y).toBeGreaterThan(2 * ROW);
			expect(y).toBeLessThan(3 * ROW);
		}
		expect(anyCrossing(paths)).toBe(false);
	});

	it("loops on one box in and out without crossing the ones that pass", () => {
		const paths = routeLoops([plan(2, 2), plan(2, 0), plan(4, 2)], SPACING);
		const self = paths[0]!.points;
		expect(self[0]!.y).toBeGreaterThan(self[3]!.y);
		expect(anyCrossing(paths)).toBe(false);
	});

	it("comes up into a box from below when others sit right of it", () => {
		const [path] = routeLoops([{ ...plan(3, 1), to: beside(1, "left", -100) }], SPACING);
		expect(path!.points).toEqual([
			{ x: 0, y: 3.5 * ROW },
			{ x: 20, y: 3.5 * ROW },
			{ x: 20, y: 2 * ROW + 6 },
			{ x: -125, y: 2 * ROW + 6 },
			{ x: -125, y: 2 * ROW },
		]);
		expect(path!.label).toEqual({ x: 20, y: (3.5 * ROW + 2 * ROW + 6) / 2 });
	});

	it("runs the leftmost end deepest under a row, so no channel crosses another's way up", () => {
		const left = beside(1, "left", -325);
		const middle = beside(1, "middle", -100);
		const paths = routeLoops(
			[
				{ ...plan(3, 1), to: left },
				{ ...plan(4, 1), to: middle },
				{ ...plan(5, 1), to: middle },
			],
			SPACING
		);
		const channels = paths.map((path) => path.points.at(-2)!);
		const ups = paths.map((path) => path.points.at(-1)!);
		expect(new Set(ups.map((up) => up.x)).size).toBe(3);
		for (const up of ups) expect(up.y).toBe(2 * ROW);
		expect(channels[0]!.y).toBeGreaterThan(channels[1]!.y);
		expect(channels[1]!.y).toBeGreaterThan(channels[2]!.y);
		for (const channel of channels) expect(channel.y).toBeGreaterThan(2 * ROW);
		expect(anyLineCrossing(paths)).toBe(false);
	});

	it("takes a loop that runs down left of one that runs up, on a box with others beside it", () => {
		const box = beside(2, "box", -100);
		const paths = routeLoops(
			[
				{ ...plan(4, 2), to: box },
				{ ...plan(2, 0), from: box },
			],
			SPACING
		);
		expect(paths[0]!.points.at(-1)!.x).toBeLessThan(paths[1]!.points[0]!.x);
		expect(anyLineCrossing(paths)).toBe(false);
	});

	it("puts no counter on another counter or on another loop's line where it has room", () => {
		const plans = [plan(3, 2), plan(4, 3), plan(8, 3), plan(9, 1)];
		const paths = routeLoops(plans, SPACING);
		const rects = paths.map((path) => badgeRect(path.label, BADGE));
		rects.forEach((rect, i) => {
			expect(paths[i]!.label.x).toBe(paths[i]!.points[1]!.x);
			rects.forEach((other, j) => {
				if (i !== j) expect(apart(rect, other)).toBe(true);
			});
		});
		// Every counter here has room clear of the other loops' lines.
		rects.forEach((rect, i) => {
			paths.forEach((other, j) => {
				if (i !== j)
					for (const line of linesOf(other)) expect(apart(rect, line)).toBe(true);
			});
		});
	});
});
