// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { Edges } from "@/lib/place-beside";

import { placeCard } from "./place";

const CARD = { width: 316, height: 170 };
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
		expect(placeCard(box(10, 540, 260, 30), CARD, SMALL, FOOT)).toMatchObject({
			side: "right",
			left: 286,
		});
		expect(placeCard(box(700, 100, 200, 30), CARD, SMALL, FOOT)).toMatchObject({
			side: "left",
			left: 368,
		});
		expect(placeCard(box(200, 300, 600, 200), CARD, SMALL, FOOT)).toMatchObject({
			side: "top",
			top: 114,
		});
		expect(placeCard(box(200, 60, 600, 200), CARD, SMALL, FOOT)).toMatchObject({
			side: "bottom",
			top: 276,
		});
	});

	it("keeps all of the card in the window and its arrow on the control", () => {
		const place = placeCard(box(10, 540, 260, 30), CARD, SMALL, FOOT);
		expect(place.top + CARD.height).toBeLessThanOrEqual(SMALL.height);
		expect(place.top + place.arrow).toBeGreaterThanOrEqual(540);
	});

	it("waits in the sidebar with nothing to point at or no room around it", () => {
		const waits = { side: null, left: 10, top: 350 };
		expect(placeCard(null, CARD, SMALL, FOOT)).toMatchObject(waits);
		expect(placeCard(box(100, 60, 760, 480), CARD, SMALL, FOOT)).toMatchObject(waits);
	});

	it("waits in the window's corner while the sidebar is hidden", () => {
		expect(placeCard(null, CARD, SMALL, null)).toMatchObject({
			side: null,
			left: 632,
			top: 394,
		});
	});
});
