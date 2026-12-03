// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";
import { formatFor } from "./format";

describe("compact numbers", () => {
	it("shortens thousands in every language", () => {
		expect(formatFor("en").compact(10_404)).toBe("10K");
		expect(formatFor("de").compact(999)).toBe("999");
		expect(formatFor("de").compact(1_250)).toBe("1 Tsd.");
		expect(formatFor("de").compact(262_907)).toBe("263 Tsd.");
		expect(formatFor("de").compact(1_200_000)).toBe("1 Mio.");
	});
});
