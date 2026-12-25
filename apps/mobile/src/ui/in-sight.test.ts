// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { expect, it } from "vitest";

import { offsetToShow } from "./in-sight";

// A list under a 100 point header that the keyboard left 300 points.
const list = { top: 100, height: 300 };

it("leaves a list alone while its field shows", () => {
	expect(offsetToShow(list, 100, { top: 200, height: 44 })).toBeNull();
	expect(offsetToShow(list, 100, { top: 344, height: 44 })).toBeNull();
});

it("scrolls a field behind the keyboard up to just over it", () => {
	// Its end is at 644, and the list ends at 400.
	expect(offsetToShow(list, 100, { top: 600, height: 44 })).toBe(256);
	// The same from a list that's 80 points down already.
	expect(offsetToShow(list, 20, { top: 600, height: 44 })).toBe(336);
});
