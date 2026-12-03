// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A workflow for tests, shaped like a real review run: one node fans out to
// five gates in a folded group, the gates come back together on one node,
// and three loops go back over spans that overlap.

import type { LoopState, NodeShape, RunShape } from "../bindings";

const node = (id: string, label: string, group: string | null = null): NodeShape => ({
	id,
	label,
	group,
	lane: null,
	host: null,
});

/** The five gates, in order. */
export const GATES = ["testing", "security", "edges", "chaos", "perf"] as const;

/** The run's shape, with the gates in the folded group "gates". */
export const REVIEW_SHAPE: RunShape = {
	nodes: [
		node("interview", "Interview"),
		node("research", "Research"),
		node("design", "Design"),
		node("approve", "Approve"),
		node("plan", "Implementation plan"),
		node("implement", "Implement"),
		node("quality", "Code quality"),
		node("testing", "Testing", "gates"),
		node("security", "Security", "gates"),
		node("edges", "Edge cases", "gates"),
		node("chaos", "Chaos", "gates"),
		node("perf", "Performance", "gates"),
		node("integrate", "Integrate fixes"),
		node("validate", "Validate"),
		node("docs", "Docs"),
		node("source", "Source control"),
		node("ci", "CI watch"),
	],
	edges: [
		{ from: "interview", to: "research" },
		{ from: "research", to: "design" },
		{ from: "design", to: "approve" },
		{ from: "approve", to: "plan" },
		{ from: "plan", to: "implement" },
		{ from: "implement", to: "quality" },
		...GATES.map((gate) => ({ from: "quality", to: gate })),
		...GATES.map((gate) => ({ from: gate, to: "integrate" })),
		{ from: "integrate", to: "validate" },
		{ from: "validate", to: "docs" },
		{ from: "docs", to: "source" },
		{ from: "source", to: "ci" },
	],
	groups: [{ id: "gates", label: "Analysis gates", collapsed: true }],
	hash: "review",
};

/** Three loops back to "integrate" and the gates, over spans that overlap. */
export const REVIEW_LOOPS: LoopState[] = [
	{ from: "integrate", to: "gates", label: null, count: 4, budget: null },
	{ from: "validate", to: "integrate", label: null, count: 1, budget: 3 },
	{ from: "ci", to: "integrate", label: null, count: 1, budget: 3 },
];
