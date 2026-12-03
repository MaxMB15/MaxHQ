// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { turningOf } from "./orientation";

describe("turningOf", () => {
	it("keeps a phone upright until a picture shows whole", () => {
		expect(turningOf(false, false)).toBe("upright");
		expect(turningOf(true, false)).toBe("sideways");
	});

	it("lets a tablet turn any way, viewing or not", () => {
		expect(turningOf(false, true)).toBe("any");
		expect(turningOf(true, true)).toBe("any");
	});
});
