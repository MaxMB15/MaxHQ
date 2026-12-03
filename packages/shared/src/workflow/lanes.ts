// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Where loops run beside a column of boxes, on the canvas and in the
// Workflow tab alike. A loop leaves the right side of the box it went back
// from, runs along a lane of its own, and comes back into the right side of
// the box it went to. Loops that share rows get lanes apart, nested by span
// with the shortest nearest the boxes. The ends on one box spread out in an
// order where none of their lines cross, and each loop's counter sits on
// its own lane, clear of the other loops and counters.

/** A point, in whatever space the view draws in. */
export type Point = { readonly x: number; readonly y: number };

/** The box at one end of a loop: which box it is, the rows it spans, and its right edge. */
export type LoopEnd = {
	readonly key: string;
	readonly top: number;
	readonly bottom: number;
	readonly right: number;
};

/** A counter's size. */
export type BadgeSize = { readonly width: number; readonly height: number };

/** A loop to route. */
export type LoopPlan = {
	readonly from: LoopEnd;
	readonly to: LoopEnd;
	/** The nearest x its lane may take, clear of what sits beside its span. */
	readonly base: number;
	readonly badge: BadgeSize;
};

/** How far apart lanes and ends sit. */
export type LaneSpacing = {
	/** From one lane to the next one out. */
	readonly step: number;
	/** Between two ends on one box's side, at most. */
	readonly port: number;
	/** Kept free at a box's top and bottom when its ends spread out. */
	readonly inset: number;
};

/** A loop's route, out from its box, along its lane and back, and where its counter's center sits. */
export type LoopPath = {
	readonly points: readonly Point[];
	readonly label: Point;
};

type Span = { readonly top: number; readonly bottom: number };

/** A rectangle, by its sides. */
export type Rect = {
	readonly left: number;
	readonly right: number;
	readonly top: number;
	readonly bottom: number;
};

// The room a counter keeps from lines and other counters.
const CLEAR = 2;

const spanOf = (plan: LoopPlan): Span => ({
	top: Math.min(plan.from.top, plan.to.top),
	bottom: Math.max(plan.from.bottom, plan.to.bottom),
});

const overlaps = (a: Span, b: Span): boolean => a.top <= b.bottom && b.top <= a.bottom;

const hits = (a: Rect, b: Rect): boolean =>
	a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

const middle = (end: LoopEnd): number => (end.top + end.bottom) / 2;

// The loops' indexes, the shortest span first.
const shortestFirst = (spans: readonly Span[]): number[] => {
	const length = (i: number) => spans[i]!.bottom - spans[i]!.top;
	return spans
		.map((_, i) => i)
		.sort((a, b) => length(a) - length(b) || spans[a]!.top - spans[b]!.top);
};

/**
 * Each loop's lane x, in the order given. The shortest goes first, and each
 * takes its base or the first lane past every lane a loop it shares rows
 * with already took, so those never share a lane and a loop inside another
 * runs inside it.
 */
export const laneXs = (plans: readonly LoopPlan[], step: number): number[] => {
	const spans = plans.map(spanOf);
	const xs: number[] = [];
	const done: number[] = [];
	for (const i of shortestFirst(spans)) {
		let x = plans[i]!.base;
		for (const j of done) if (overlaps(spans[i]!, spans[j]!)) x = Math.max(x, xs[j]! + step);
		xs[i] = x;
		done.push(i);
	}
	return xs;
};

// One loop's end on a box. `way` sorts the ends down the box's side: lanes
// that run up first, then a loop on the box itself, coming back in above
// where it leaves, then lanes that run down.
type Port = { readonly loop: number; readonly side: "from" | "to"; readonly way: number };

const UP = 0;
const SELF_IN = 1;
const SELF_OUT = 2;
const DOWN = 3;

/**
 * The y of each loop's two ends. The ends on one box spread around its
 * middle so none of their lines cross: of the lanes that run up, the inner
 * leaves highest; of the ones that run down, the inner leaves lowest.
 */
const portYs = (
	plans: readonly LoopPlan[],
	xs: readonly number[],
	spacing: LaneSpacing
): { from: number; to: number }[] => {
	const boxes = new Map<string, { end: LoopEnd; ports: Port[] }>();
	plans.forEach((plan, loop) => {
		for (const side of ["from", "to"] as const) {
			const end = plan[side];
			const other = plan[side === "from" ? "to" : "from"];
			const way =
				other.key === end.key
					? side === "to"
						? SELF_IN
						: SELF_OUT
					: middle(other) < middle(end)
						? UP
						: DOWN;
			const box = boxes.get(end.key) ?? { end, ports: [] };
			box.ports.push({ loop, side, way });
			boxes.set(end.key, box);
		}
	});
	const ys = plans.map(() => ({ from: 0, to: 0 }));
	for (const { end, ports } of boxes.values()) {
		// Inner lanes first going up, and outer lanes first going down.
		const order = (port: Port) =>
			port.way === UP || port.way === SELF_OUT ? xs[port.loop]! : -xs[port.loop]!;
		ports.sort((a, b) => a.way - b.way || order(a) - order(b));
		const room = end.bottom - end.top - 2 * spacing.inset;
		const gap = ports.length > 1 ? Math.min(spacing.port, room / (ports.length - 1)) : 0;
		ports.forEach((port, k) => {
			ys[port.loop]![port.side] = middle(end) + (k - (ports.length - 1) / 2) * gap;
		});
	}
	return ys;
};

const segmentsOf = (points: readonly Point[]): Rect[] =>
	points.slice(1).map((p, k) => {
		const q = points[k]!;
		return {
			left: Math.min(p.x, q.x),
			right: Math.max(p.x, q.x),
			top: Math.min(p.y, q.y),
			bottom: Math.max(p.y, q.y),
		};
	});

/** The rectangle a counter covers, centered on a point. */
export const badgeRect = (at: Point, badge: BadgeSize, room = 0): Rect => ({
	left: at.x - badge.width / 2 - room,
	right: at.x + badge.width / 2 + room,
	top: at.y - badge.height / 2 - room,
	bottom: at.y + badge.height / 2 + room,
});

/**
 * Where a counter sits on its loop's lane: nearest the middle where it's
 * clear of the other loops and counters, else clear of the counters, else
 * the middle.
 */
const placeBadge = (
	x: number,
	ends: { from: number; to: number },
	badge: BadgeSize,
	lines: readonly Rect[],
	badges: readonly Rect[]
): Point => {
	const top = Math.min(ends.from, ends.to);
	const bottom = Math.max(ends.from, ends.to);
	const mid = (top + bottom) / 2;
	const reach = Math.max(0, (bottom - top - badge.height) / 2);
	const ys = [mid];
	for (let d = 2; d <= reach; d += 2) ys.push(mid - d, mid + d);
	const clearOf = (rects: readonly Rect[]) => (y: number) =>
		rects.every((rect) => !hits(badgeRect({ x, y }, badge, CLEAR), rect));
	const y = ys.find(clearOf([...lines, ...badges])) ?? ys.find(clearOf(badges)) ?? mid;
	return { x, y };
};

/** Routes loops beside a column of boxes, in the order given. */
export const routeLoops = (plans: readonly LoopPlan[], spacing: LaneSpacing): LoopPath[] => {
	const xs = laneXs(plans, spacing.step);
	const ys = portYs(plans, xs, spacing);
	const points = plans.map((plan, i): Point[] => [
		{ x: plan.from.right, y: ys[i]!.from },
		{ x: xs[i]!, y: ys[i]!.from },
		{ x: xs[i]!, y: ys[i]!.to },
		{ x: plan.to.right, y: ys[i]!.to },
	]);
	const segments = points.map(segmentsOf);
	const labels: Point[] = [];
	const badges: Rect[] = [];
	for (const i of shortestFirst(plans.map(spanOf))) {
		const others = segments.filter((_, j) => j !== i).flat();
		const label = placeBadge(xs[i]!, ys[i]!, plans[i]!.badge, others, badges);
		labels[i] = label;
		badges.push(badgeRect(label, plans[i]!.badge));
	}
	return plans.map((_, i) => ({ points: points[i]!, label: labels[i]! }));
};
