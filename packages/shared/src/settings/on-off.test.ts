// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { readOnOff, writeOnOff } from "./on-off";

describe("a setting that's on until you turn it off", () => {
	it("is on unless it was turned off", () => {
		expect(readOnOff(null)).toBe(true);
		expect(readOnOff("on")).toBe(true);
		expect(readOnOff(writeOnOff(false))).toBe(false);
		expect(readOnOff(writeOnOff(true))).toBe(true);
	});
});
