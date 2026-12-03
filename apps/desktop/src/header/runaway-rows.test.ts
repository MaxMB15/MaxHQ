// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { isRunawayRow, readCleared } from "./runaway-rows";

describe("readCleared", () => {
	it("keeps the saved strings", () => {
		expect([...readCleared('["runaway:a:memory:1", "runaway:b:cpu:2"]')]).toEqual([
			"runaway:a:memory:1",
			"runaway:b:cpu:2",
		]);
	});

	it("drops what isn't a string", () => {
		expect([...readCleared('["runaway:a:memory:1", 4, null, {}]')]).toEqual([
			"runaway:a:memory:1",
		]);
	});

	it("reads nothing saved, a broken value or a non-list as none cleared", () => {
		expect(readCleared(null).size).toBe(0);
		expect(readCleared("{not json").size).toBe(0);
		expect(readCleared('{"runaway:a:memory:1": true}').size).toBe(0);
		expect(readCleared('"runaway:a:memory:1"').size).toBe(0);
	});
});

describe("isRunawayRow", () => {
	it("tells a runaway row from a notice's", () => {
		expect(isRunawayRow({ key: "runaway:agent-release:memory:50912" })).toBe(true);
		expect(isRunawayRow({ key: "notice-12" })).toBe(false);
	});
});
