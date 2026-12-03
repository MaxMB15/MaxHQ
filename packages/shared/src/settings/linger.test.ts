// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { DEFAULT_LINGER_MINUTES, lingerMs, lingerOf, lingerOptions } from "./linger";

describe("the hidden feed setting", () => {
	it("is ten minutes until you pick, and for anything it can't read", () => {
		expect(DEFAULT_LINGER_MINUTES).toBe(10);
		for (const kept of [null, undefined, "", " ", "7", "-5", "2.5", "never", "1e1"]) {
			expect(lingerOf(kept)).toBe(10);
		}
	});

	it("reads back each choice, Never included", () => {
		expect(lingerOf("2")).toBe(2);
		expect(lingerOf(" 60\n")).toBe(60);
		expect(lingerOf("0")).toBe(0);
	});

	it("waits the minutes, and never for Never", () => {
		expect(lingerMs(10)).toBe(600_000);
		expect(lingerMs(2)).toBe(120_000);
		expect(lingerMs(0)).toBeNull();
	});

	it("offers the times shortest first with Never last", () => {
		expect(lingerOptions(10).map((option) => option.label)).toEqual([
			"2 minutes",
			"5 minutes",
			"10 minutes",
			"30 minutes",
			"1 hour",
			"Never",
		]);
		expect(lingerOptions(0).map((option) => option.value)).toEqual([
			"2",
			"5",
			"10",
			"30",
			"60",
			"0",
		]);
	});
});
