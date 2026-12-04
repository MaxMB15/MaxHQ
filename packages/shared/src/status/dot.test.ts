// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { ACTIVITY_LABEL } from "./activity";
import { CONNECTION_LABEL } from "./connection";
import { ACTIVITY_DOT, CONNECTION_DOT, type DotShape } from "./dot";

const key = (shape: DotShape) => JSON.stringify(shape);

describe("dot shapes", () => {
	it("draws every activity look, each its own way", () => {
		expect(Object.keys(ACTIVITY_DOT).sort()).toEqual(Object.keys(ACTIVITY_LABEL).sort());
		const shapes = Object.values(ACTIVITY_DOT).map(key);
		expect(new Set(shapes).size).toBe(shapes.length);
	});

	it("draws every connection look, each its own way", () => {
		expect(Object.keys(CONNECTION_DOT).sort()).toEqual(Object.keys(CONNECTION_LABEL).sort());
		const shapes = Object.values(CONNECTION_DOT).map(key);
		expect(new Set(shapes).size).toBe(shapes.length);
	});

	it("tells starting from busy by speed, not only by color", () => {
		expect(ACTIVITY_DOT.starting).toMatchObject({ kind: "spin", slow: true });
		expect(ACTIVITY_DOT.busy).toMatchObject({ kind: "spin", slow: false });
	});

	it("gives the states that share a color different shapes", () => {
		const ready = Object.values(ACTIVITY_DOT).filter((s) => s.tone === "ready");
		expect(new Set(ready.map((s) => s.kind)).size).toBe(ready.length);
	});

	it("draws waiting as its own turning ring, apart from busy and from done", () => {
		expect(ACTIVITY_DOT.waiting).toEqual({ kind: "wait", tone: "strong" });
		for (const look of ["idle", "done_unread", "busy", "starting", "needs_input"] as const) {
			expect(ACTIVITY_DOT[look].kind).not.toBe("wait");
		}
	});

	it("marks an update in the accent color, apart from every state", () => {
		expect(ACTIVITY_DOT.update).toEqual({ kind: "glow", tone: "primary" });
		const others = Object.entries(ACTIVITY_DOT).filter(([look]) => look !== "update");
		for (const [, shape] of others) expect(shape.tone).not.toBe("primary");
	});
});
