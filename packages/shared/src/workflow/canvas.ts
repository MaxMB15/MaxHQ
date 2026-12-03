// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What the canvas draws, worked out from a run: where each card and group
// box sits, the edges between cards, the loops on lanes to their right,
// and the timeline's rows and bars. The layout comes from ELK, which a
// view runs on the graph `elkGraph` builds and reads back with `fromElk`,
// or from `columnLayout` where ELK can't run. It depends only on the
// shape, so a view lays a run out once per `shape.hash`.

import { t, formatNumber } from "../i18n";

import type {
	AgentId,
	LoopState,
	NodeShape,
	NodeState,
	NodeStatus,
	RunShape,
	Tone,
} from "../bindings";
import { formatDuration } from "../status/format";
import { glyphOf } from "./glyphs";
import { type BadgeSize, type LoopEnd, type Point, routeLoops } from "./lanes";
import { loopCount, loopTone } from "./layout";

export type { Point } from "./lanes";

/** A card's size. */
export const CARD = { width: 200, height: 56 } as const;

// The room around a group's members, with its label on top.
const PAD = { top: 30, side: 12, bottom: 12 } as const;
// A group's header: how tall it is, where its label starts, and the room
// the label keeps from an edge that crosses the header.
const HEADER = { height: 28, left: 12, clear: 8 } as const;
// The gap between cards in the fallback column.
const GAP = 28;
// How far right of what sits beside it a loop runs at least, how far apart
// lanes sit, how far apart two loop ends on one box sit at most, and how far
// under a card its loops run when other cards sit right of it.
const LANE = { first: 28, step: 20, port: 16, inset: 10, under: PAD.bottom / 2 } as const;

export type Box = {
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
};

/** A group's box around its members. */
export type GroupBox = Box & {
	readonly id: string;
	readonly label: string;
	/** Its members' ids, in the workflow's order. */
	readonly members: readonly string[];
};

/** An edge's route, from the bottom of the node needed to the top of the one that needs it. */
export type CanvasEdge = {
	readonly id: string;
	readonly from: string;
	readonly to: string;
	readonly points: readonly Point[];
};

/** Where everything sits, in one coordinate space. */
export type CanvasLayout = {
	/** The shape's hash, which this layout is for. */
	readonly hash: string;
	/** Each card's box, by node id. */
	readonly nodes: ReadonlyMap<string, Box>;
	readonly groups: readonly GroupBox[];
	readonly edges: readonly CanvasEdge[];
};

/** The part of an ELK graph the canvas builds and reads. */
export type ElkGraph = {
	readonly id: string;
	readonly layoutOptions?: Readonly<Record<string, string>>;
	readonly ports?: readonly {
		readonly id: string;
		readonly layoutOptions?: Readonly<Record<string, string>>;
	}[];
	readonly x?: number;
	readonly y?: number;
	readonly width?: number;
	readonly height?: number;
	readonly children?: readonly ElkGraph[];
	readonly edges?: readonly {
		readonly id: string;
		readonly sources: readonly string[];
		readonly targets: readonly string[];
		readonly sections?: readonly {
			readonly startPoint: Point;
			readonly endPoint: Point;
			readonly bendPoints?: readonly Point[];
		}[];
	}[];
};

/** The options the canvas lays out with. Coordinates come back from the root. */
export const ELK_OPTIONS: Readonly<Record<string, string>> = {
	"elk.algorithm": "layered",
	"elk.direction": "DOWN",
	"elk.hierarchyHandling": "INCLUDE_CHILDREN",
	"elk.layered.considerModelOrder.strategy": "NODES_AND_EDGES",
	"elk.edgeRouting": "ORTHOGONAL",
	// Centers a chain of cards over a wide group, where Brandes-Koepf lines
	// it up with one member and the fans around the group come out lopsided.
	"elk.layered.nodePlacement.strategy": "NETWORK_SIMPLEX",
	"elk.spacing.nodeNode": "28",
	"elk.layered.spacing.nodeNodeBetweenLayers": "40",
	// Keeps a fan's split clear of the card it leaves, so its trunk shows.
	"elk.layered.spacing.edgeNodeBetweenLayers": "20",
	"elk.json.shapeCoords": "ROOT",
	"elk.json.edgeCoords": "ROOT",
};

// Nodes and groups each have ids unique among their own kind, so ELK gets
// them under a prefix each.
const nodeKey = (id: string) => `n:${id}`;
const groupKey = (id: string) => `g:${id}`;
// A card's port, for the edges of a fan.
const outKey = (id: string) => `n:${id}:out`;
const inKey = (id: string) => `n:${id}:in`;

/**
 * The edges ELK lays out: the ones that point forward in the workflow's
 * order between nodes it has, once each. A loop goes back, so it has its
 * own lane instead.
 */
export const forwardEdges = (shape: RunShape): { from: string; to: string }[] => {
	const order = new Map(shape.nodes.map((node, i) => [node.id, i]));
	const seen = new Set<string>();
	return shape.edges.filter(({ from, to }) => {
		const a = order.get(from);
		const b = order.get(to);
		const key = `${from}\n${to}`;
		if (a === undefined || b === undefined || a >= b || seen.has(key)) return false;
		seen.add(key);
		return true;
	});
};

// The shape in the workflow's order, with each group in the place of its
// first member and its members inside it.
type Item =
	| { readonly kind: "node"; readonly node: NodeShape }
	| { readonly kind: "group"; readonly id: string; readonly label: string; members: NodeShape[] };

const itemsOf = (shape: RunShape): Item[] => {
	const groups = new Map(shape.groups.map((group) => [group.id, group]));
	const items: Item[] = [];
	const placed = new Map<string, Extract<Item, { kind: "group" }>>();
	for (const node of shape.nodes) {
		const group = node.group === null ? undefined : groups.get(node.group);
		if (!group) {
			items.push({ kind: "node", node });
			continue;
		}
		let item = placed.get(group.id);
		if (!item) {
			item = { kind: "group", id: group.id, label: group.label, members: [] };
			placed.set(group.id, item);
			items.push(item);
		}
		item.members.push(node);
	}
	return items;
};

// The ids that turn up more than once.
const repeated = (ids: readonly string[]): Set<string> => {
	const seen = new Set<string>();
	const twice = new Set<string>();
	for (const id of ids) (seen.has(id) ? twice : seen).add(id);
	return twice;
};

/**
 * Which nodes fan. A node several nodes need fans out: its edges leave
 * from one port, so ELK draws one trunk that splits near the nodes it leads
 * to. A node that needs several fans in the same way, from the nodes that
 * don't fan out themselves. No edge joins a fan at both ends. ELK's
 * mergeEdges does, and then edges that meet in one gap share a line
 * between nodes that aren't joined.
 */
const fansOf = (edges: readonly { from: string; to: string }[]) => {
	const out = repeated(edges.map((edge) => edge.from));
	const into = repeated(edges.filter((edge) => !out.has(edge.from)).map((edge) => edge.to));
	return { out, into };
};

type Fans = ReturnType<typeof fansOf>;

// About how wide a group's header label runs at 11px: its name, a gap, and
// how many of its members are done.
const labelWidth = (label: string, members: number): number =>
	Math.ceil((label.length + 2 * String(members).length + 1) * 6.4 + 6);

// The room left of a group's members, so the edge down into the first one
// passes right of the label. At most half a card more than the other sides,
// where a long label gets cut short instead.
const padLeft = (label: string, members: number): number =>
	Math.min(
		PAD.side + CARD.width / 2,
		Math.max(PAD.side, HEADER.left + labelWidth(label, members) + HEADER.clear - CARD.width / 2)
	);

const card = (node: NodeShape, fans: Fans): ElkGraph => {
	const ports = [
		...(fans.out.has(node.id)
			? [{ id: outKey(node.id), layoutOptions: { "elk.port.side": "SOUTH" } }]
			: []),
		...(fans.into.has(node.id)
			? [{ id: inKey(node.id), layoutOptions: { "elk.port.side": "NORTH" } }]
			: []),
	];
	if (ports.length === 0) return { id: nodeKey(node.id), ...CARD };
	return {
		id: nodeKey(node.id),
		...CARD,
		layoutOptions: { "elk.portConstraints": "FIXED_SIDE" },
		ports,
	};
};

/** The graph ELK lays a shape out from. */
export const elkGraph = (shape: RunShape): ElkGraph => {
	const edges = forwardEdges(shape);
	const fans = fansOf(edges);
	return {
		id: "root",
		layoutOptions: ELK_OPTIONS,
		children: itemsOf(shape).map((item) =>
			item.kind === "node"
				? card(item.node, fans)
				: {
						id: groupKey(item.id),
						layoutOptions: {
							"elk.direction": "DOWN",
							"elk.padding": `[top=${PAD.top},left=${padLeft(item.label, item.members.length)},bottom=${PAD.bottom},right=${PAD.side}]`,
						},
						children: item.members.map((member) => card(member, fans)),
					}
		),
		edges: edges.map(({ from, to }, i) => ({
			id: `e${i}`,
			sources: [fans.out.has(from) ? outKey(from) : nodeKey(from)],
			targets: [fans.into.has(to) && !fans.out.has(from) ? inKey(to) : nodeKey(to)],
		})),
	};
};

const boxOf = (graph: ElkGraph): Box => ({
	x: graph.x ?? 0,
	y: graph.y ?? 0,
	width: graph.width ?? CARD.width,
	height: graph.height ?? CARD.height,
});

// A straight route between two cards, for an edge ELK gave no route.
const straight = (from: Box, to: Box): Point[] => [
	{ x: from.x + from.width / 2, y: from.y + from.height },
	{ x: to.x + to.width / 2, y: to.y },
];

/** A layout from what ELK returned for `elkGraph(shape)`. */
export const fromElk = (shape: RunShape, laid: ElkGraph): CanvasLayout => {
	const nodes = new Map<string, Box>();
	const groups: GroupBox[] = [];
	const labels = new Map(shape.groups.map((group) => [group.id, group.label]));
	for (const child of laid.children ?? []) {
		if (child.id.startsWith("n:")) {
			nodes.set(child.id.slice(2), boxOf(child));
			continue;
		}
		const id = child.id.slice(2);
		const members = (child.children ?? []).map((member) => member.id.slice(2));
		for (const member of child.children ?? []) nodes.set(member.id.slice(2), boxOf(member));
		groups.push({ ...boxOf(child), id, label: labels.get(id) ?? id, members });
	}
	const edges = forwardEdges(shape).flatMap(({ from, to }, i): CanvasEdge[] => {
		const a = nodes.get(from);
		const b = nodes.get(to);
		if (!a || !b) return [];
		const section = laid.edges?.find((edge) => edge.id === `e${i}`)?.sections?.[0];
		const points = section
			? [section.startPoint, ...(section.bendPoints ?? []), section.endPoint]
			: straight(a, b);
		return [{ id: `${from}->${to}`, from, to, points }];
	});
	return { hash: shape.hash, nodes, groups, edges };
};

/**
 * A layout with no ELK: one column, top down, in the workflow's order,
 * with each group's members boxed together. Tests use it, and so does a
 * canvas whose layout worker failed.
 */
export const columnLayout = (shape: RunShape): CanvasLayout => {
	const nodes = new Map<string, Box>();
	const groups: GroupBox[] = [];
	const items = itemsOf(shape);
	const pads = new Map(
		items.flatMap((item) =>
			item.kind === "group"
				? [[item.id, padLeft(item.label, item.members.length)] as const]
				: []
		)
	);
	const x = Math.max(PAD.side, ...pads.values());
	let y = 0;
	const place = (node: NodeShape) => {
		nodes.set(node.id, { x, y, ...CARD });
		y += CARD.height + GAP;
	};
	for (const item of items) {
		if (item.kind === "node") {
			place(item.node);
			continue;
		}
		const top = y;
		y += PAD.top;
		for (const member of item.members) place(member);
		y += PAD.bottom - GAP;
		const pad = pads.get(item.id)!;
		groups.push({
			id: item.id,
			label: item.label,
			members: item.members.map((member) => member.id),
			x: x - pad,
			y: top,
			width: pad + CARD.width + PAD.side,
			height: y - top,
		});
		y += GAP;
	}
	const edges = forwardEdges(shape).map(({ from, to }) => ({
		id: `${from}->${to}`,
		from,
		to,
		points: straight(nodes.get(from)!, nodes.get(to)!),
	}));
	return { hash: shape.hash, nodes, groups, edges };
};

/**
 * How wide a group's header label may run: from where it starts to the
 * first edge that crosses the header, less the room it keeps from it.
 */
export const labelRoom = (group: GroupBox, edges: readonly CanvasEdge[]): number => {
	const left = group.x + HEADER.left;
	const top = group.y;
	const bottom = group.y + HEADER.height;
	let right = group.x + group.width - HEADER.left;
	for (const { points } of edges) {
		points.slice(1).forEach((p, k) => {
			const q = points[k]!;
			const crosses =
				Math.max(p.y, q.y) > top &&
				Math.min(p.y, q.y) < bottom &&
				Math.max(p.x, q.x) > left;
			if (crosses) right = Math.min(right, Math.max(left, Math.min(p.x, q.x)) - HEADER.clear);
		});
	}
	return Math.max(0, right - left);
};

/** A loop's route on a lane of its own, right of what sits beside it. */
export type LoopRoute = {
	readonly loop: LoopState;
	readonly points: readonly Point[];
	/** Where its counter's center sits. */
	readonly label: Point;
	/** What its counter says, and the counter's size. */
	readonly text: string;
	readonly badge: BadgeSize;
	/** Whether it hasn't run yet, which draws it dashed and quiet. */
	readonly possible: boolean;
	readonly tone: Tone;
};

/**
 * What a loop's end is drawn at: a card, or the box of a group it goes back
 * to. A card with another card right of it in its rows, as a group's member
 * has, takes its loops from below, so they don't run through that card.
 */
const loopEnd = (layout: CanvasLayout, key: string): LoopEnd | undefined => {
	const card = layout.nodes.get(key);
	const box = card ?? layout.groups.find((group) => group.id === key);
	if (!box) return undefined;
	const end = { key, top: box.y, bottom: box.y + box.height, right: box.x + box.width };
	const beside =
		card !== undefined &&
		[...layout.nodes.values()].some(
			(other) =>
				other.x >= end.right && other.y < end.bottom && end.top < other.y + other.height
		);
	if (!beside) return end;
	return { ...end, under: { x: box.x + box.width * 0.75, y: end.bottom + LANE.under } };
};

// The box around a route.
const boundsOf = (points: readonly Point[]): Box => {
	const xs = points.map((p) => p.x);
	const ys = points.map((p) => p.y);
	const x = Math.min(...xs);
	const y = Math.min(...ys);
	return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
};

/** A loop counter's size on the canvas, for its text at 10px. */
export const canvasBadge = (text: string): BadgeSize => ({
	width: Math.max(16, Math.ceil(text.length * 6.2 + 10)),
	height: 16,
});

/**
 * The loops to draw, each on a lane of its own right of the cards, groups
 * and edges beside its span, nested by span with the shortest nearest.
 * Loops that haven't run show only with `possible`.
 */
export const loopRoutes = (
	layout: CanvasLayout,
	loops: readonly LoopState[],
	possible: boolean
): LoopRoute[] => {
	const shown = loops.flatMap((loop) => {
		if (loop.count === 0 && !possible) return [];
		const from = loopEnd(layout, loop.from);
		const to = loopEnd(layout, loop.to);
		if (!from || !to) return [];
		const text = loop.count === 0 ? "0" : loopCount(loop);
		return [{ loop, from, to, text }];
	});
	const beside = [
		...layout.nodes.values(),
		...layout.groups,
		...layout.edges.map((edge) => boundsOf(edge.points)),
	];
	const plans = shown.map(({ from, to, text }) => {
		const top = Math.min(from.top, to.top);
		const bottom = Math.max(from.bottom, to.bottom);
		// Strictly inside, so the edges that only arrive on the span's top
		// card don't push its lane out past them.
		const rights = beside
			.filter((box) => box.y < bottom && top < box.y + box.height)
			.map((box) => box.x + box.width);
		return { from, to, base: Math.max(0, ...rights) + LANE.first, badge: canvasBadge(text) };
	});
	const paths = routeLoops(plans, LANE);
	return shown.map(({ loop, text }, i) => ({
		loop,
		points: paths[i]!.points,
		label: paths[i]!.label,
		text,
		badge: plans[i]!.badge,
		possible: loop.count === 0,
		tone: loop.count === 0 ? "neutral" : loopTone(loop),
	}));
};

const lengthOf = (points: readonly Point[]): number =>
	points
		.slice(1)
		.reduce((sum, p, k) => sum + Math.hypot(p.x - points[k]!.x, p.y - points[k]!.y), 0);

/**
 * Where each edge's dashes start, by edge id. The edges of a fan out share
 * their start and dash in step from there. The edges of a fan in share
 * their end instead, so they start where their dashes meet in step at it,
 * and their shared stretch reads dashed rather than nearly solid.
 */
export const dashOffsets = (edges: readonly CanvasEdge[], period: number): Map<string, number> => {
	const endKey = (edge: CanvasEdge) => {
		const end = edge.points.at(-1)!;
		return `${end.x},${end.y}`;
	};
	const shared = repeated(edges.map(endKey));
	return new Map(
		edges.map((edge) => [
			edge.id,
			shared.has(endKey(edge)) ? (period - (lengthOf(edge.points) % period)) % period : 0,
		])
	);
};

/** An SVG path through points, in straight lines. */
export const pathThrough = (points: readonly Point[]): string =>
	points.map((p, i) => `${i === 0 ? "M" : "L"} ${p.x} ${p.y}`).join(" ");

/** An open arrowhead at a route's end, pointing the way its last line runs. */
export const arrowHead = (points: readonly Point[], length = 5, half = 3): string => {
	const end = points.at(-1)!;
	const before = points.at(-2) ?? end;
	const run = Math.hypot(end.x - before.x, end.y - before.y) || 1;
	const dx = (end.x - before.x) / run;
	const dy = (end.y - before.y) / run;
	const back = { x: end.x - length * dx, y: end.y - length * dy };
	return pathThrough([
		{ x: back.x + half * dy, y: back.y - half * dx },
		end,
		{ x: back.x - half * dy, y: back.y + half * dx },
	]);
};

/** One attempt on the timeline. */
export type TimelineBar = {
	readonly start: number;
	/** When it ended, or now while it runs. */
	readonly end: number;
	readonly running: boolean;
	/** How it ended, or where its node stands while it runs. */
	readonly status: NodeStatus;
	/** When it began waiting on you, hatched from there to its end, or null. */
	readonly waitFrom: number | null;
	readonly agent: AgentId | null;
};

/** One node's row on the timeline. */
export type TimelineRow = {
	readonly node: NodeShape;
	readonly bars: readonly TimelineBar[];
};

/** The timeline of a run. */
export type Timeline = {
	readonly rows: readonly TimelineRow[];
	/** The earliest start, or now when nothing started. */
	readonly start: number;
	/** The latest end, which is now while anything runs. */
	readonly end: number;
	/** What the run doesn't say that a hatch needs, for a person to read. */
	readonly missing: readonly string[];
};

/**
 * One row per node the run doesn't leave out, one bar per attempt. A node
 * that waits on you hatches its open attempt from when the wait began. A
 * run that doesn't say when hatches the whole attempt and says so.
 */
export const timeline = (
	shape: RunShape,
	nodes: ReadonlyMap<string, NodeState>,
	now: number
): Timeline => {
	const missing: string[] = [];
	let start = Infinity;
	let end = -Infinity;
	const rows = shape.nodes.flatMap((node): TimelineRow[] => {
		const state = nodes.get(node.id);
		if (!state || state.status === "omitted") return [];
		const waits = state.status === "waiting_human";
		const bars = state.attempts.map((attempt): TimelineBar => {
			const running = attempt.end === null;
			const barEnd = attempt.end ?? Math.max(now, attempt.start);
			const since = attempt.waiting_since ?? attempt.start;
			const bar = {
				start: attempt.start,
				end: barEnd,
				running,
				status: running ? state.status : (attempt.end_status ?? "done"),
				waitFrom:
					running && waits ? Math.min(Math.max(since, attempt.start), barEnd) : null,
				agent: attempt.agent,
			};
			start = Math.min(start, bar.start);
			end = Math.max(end, bar.end);
			return bar;
		});
		const open = state.attempts.find((attempt) => attempt.end === null);
		if (waits && !open) {
			missing.push(
				t("{{node_label}} waits on you, but the run has no times for it", {
					node_label: node.label,
				})
			);
		} else if (waits && open && (open.waiting_since ?? null) === null) {
			missing.push(
				t(
					"{{node_label}} waits on you, but the run doesn't say since when, so its whole open attempt is hatched",
					{ node_label: node.label }
				)
			);
		}
		return [{ node, bars }];
	});
	return start === Infinity
		? { rows, start: now, end: now, missing }
		: { rows, start, end, missing };
};

/**
 * What a timeline bar says to a screen reader, as try `index` of its node,
 * counted from 0: how it went, how long it took, and whether it opens an
 * agent.
 */
export const barLabel = (bar: TimelineBar, index: number): string =>
	t("Try {{value1}}, {{label}}, {{value3}}{{value4}}{{value5}}", {
		value1: formatNumber(index + 1),
		label: glyphOf(bar.status).label,
		value3: formatDuration(bar.end - bar.start),
		value4: bar.running ? t(" so far") : "",
		value5: bar.agent ? t(", opens its agent") : "",
	});
