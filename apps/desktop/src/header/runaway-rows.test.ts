// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { isRunawayRow } from "./runaway-rows";

describe("isRunawayRow", () => {
	it("tells a runaway row from a notice's", () => {
		expect(isRunawayRow({ key: "runaway:agent-release:memory:50912" })).toBe(true);
		expect(isRunawayRow({ key: "notice-12" })).toBe(false);
	});
});
