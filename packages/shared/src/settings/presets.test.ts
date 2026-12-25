// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { presetOptions } from "./presets";

const values = (offered: readonly number[], current: number) =>
	presetOptions(offered, current, String).map((option) => option.value);

describe("the choices of a number", () => {
	it("puts a value set elsewhere among them, in order", () => {
		expect(values([5, 10, 30], 10)).toEqual(["5", "10", "30"]);
		expect(values([5, 10, 30], 12)).toEqual(["5", "10", "12", "30"]);
	});

	it("keeps 0 where it's offered, and last when it isn't", () => {
		expect(values([0, 24, 72], 48)).toEqual(["0", "24", "48", "72"]);
		expect(values([7, 30, 0], 14)).toEqual(["7", "14", "30", "0"]);
		expect(values([7, 30], 0)).toEqual(["7", "30", "0"]);
	});
});
