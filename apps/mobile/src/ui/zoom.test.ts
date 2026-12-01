// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { clampShift, pinchZoom, reach, settleZoom, shiftAbout, STRETCH, tapZoom } from "./zoom";

describe("reach", () => {
	it("is half the overflow when the content is larger than the view", () => {
		expect(reach(400, 2, 300)).toBe(250);
	});

	it("is nothing when the content fits", () => {
		expect(reach(200, 1, 300)).toBe(0);
	});
});

describe("clampShift", () => {
	it("keeps a shift that leaves the view covered", () => {
		expect(clampShift(100, 400, 2, 300)).toBe(100);
	});

	it("stops at the content's edge", () => {
		expect(clampShift(900, 400, 2, 300)).toBe(250);
		expect(clampShift(-900, 400, 2, 300)).toBe(-250);
	});

	it("centers content smaller than the view", () => {
		expect(clampShift(40, 200, 1, 300)).toBe(0);
	});
});

describe("shiftAbout", () => {
	it("keeps the point under a still pinch in place", () => {
		// The content point under the fingers at 50 from the middle, at zoom 1 and no shift, is 50.
		const shift = shiftAbout(0, 1, 2, 50, 50);
		// At zoom 2 that point, 50 from the content's middle, shows at shift + 2 * 50.
		expect(shift + 2 * 50).toBe(50);
	});

	it("follows the fingers as they move", () => {
		const shift = shiftAbout(10, 1, 3, 60, 90);
		// The point was (60 - 10) / 1 = 50 from the content's middle.
		expect(shift + 3 * 50).toBe(90);
	});

	it("only moves when the zoom stays put", () => {
		expect(shiftAbout(10, 2, 2, 0, 25)).toBe(35);
	});
});

describe("pinchZoom and settleZoom", () => {
	it("let a pinch stretch a little past the limits, then spring back", () => {
		expect(pinchZoom(10, 1, 5)).toBe(5 * STRETCH);
		expect(pinchZoom(0.1, 1, 5)).toBe(1 / STRETCH);
		expect(settleZoom(5.5, 1, 5)).toBe(5);
		expect(settleZoom(0.9, 1, 5)).toBe(1);
		expect(settleZoom(3, 1, 5)).toBe(3);
	});
});

describe("tapZoom", () => {
	it("zooms in from where the content starts", () => {
		expect(tapZoom(1, 1, 5)).toBe(2.5);
	});

	it("stops at the most a pinch goes", () => {
		expect(tapZoom(0.5, 0.5, 1)).toBe(1);
	});

	it("goes back out once zoomed in", () => {
		expect(tapZoom(3, 1, 5)).toBe(1);
	});
});
