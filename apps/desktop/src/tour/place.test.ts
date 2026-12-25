// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { Edges } from "@/lib/place-beside";

import { placeCard } from "./place";

const CARD = { width: 316, height: 170 };
const SIZES = { beside: CARD, waiting: { width: 260, height: 190 } };
/** The smallest window the layout is made for. */
const SMALL = { width: 960, height: 600 };
const FOOT: Edges = { left: 10, top: 0, right: 270, bottom: 520 };

const box = (left: number, top: number, width: number, height: number): Edges => ({
	left,
	top,
	right: left + width,
	bottom: top + height,
});

describe("placeCard", () => {
	it("goes right of the control, else left, else over it, else under it", () => {
		expect(placeCard(box(10, 540, 260, 30), SIZES, SMALL, FOOT)).toMatchObject({
			side: "right",
			left: 286,
		});
		expect(placeCard(box(700, 100, 200, 30), SIZES, SMALL, FOOT)).toMatchObject({
			side: "left",
			left: 368,
		});
		expect(placeCard(box(200, 300, 600, 200), SIZES, SMALL, FOOT)).toMatchObject({
			side: "top",
			top: 114,
		});
		expect(placeCard(box(200, 60, 600, 200), SIZES, SMALL, FOOT)).toMatchObject({
			side: "bottom",
			top: 276,
		});
	});

	it("keeps all of the card in the window and its arrow on the control", () => {
		const place = placeCard(box(10, 540, 260, 30), SIZES, SMALL, FOOT);
		expect(place.top + CARD.height).toBeLessThanOrEqual(SMALL.height);
		expect(place.top + place.arrow).toBeGreaterThanOrEqual(540);
	});

	it("waits in the sidebar with nothing to point at or no room around it", () => {
		const waits = { side: null, left: 10, top: 330, width: 260 };
		expect(placeCard(null, SIZES, SMALL, FOOT)).toMatchObject(waits);
		expect(placeCard(box(100, 60, 760, 480), SIZES, SMALL, FOOT)).toMatchObject(waits);
	});

	it("waits in the window's corner while the sidebar is hidden", () => {
		expect(placeCard(null, SIZES, SMALL, null)).toMatchObject({
			side: null,
			left: 688,
			top: 374,
		});
	});

	it("stays off the fields you can type in, unless every place covers one", () => {
		const spot = box(400, 60, 240, 30);
		const place = (...fields: Edges[]) => placeCard(spot, SIZES, SMALL, FOOT, fields);
		expect(place().side).toBe("left");
		const filter = box(20, 100, 240, 28);
		expect(place(filter).side).toBe("bottom");
		const editor = box(300, 200, 600, 60);
		expect(place(filter, editor)).toMatchObject({ side: null, left: 10, width: 260 });
		expect(place(filter, editor, box(20, 400, 240, 28)).side).toBe("left");
	});
});
