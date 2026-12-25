// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { bellLabel } from "./notifications";

// The usage popover's wording is tested with it in
// packages/shared/src/status/usage-text.test.ts.

describe("header", () => {
	it("says on the bell how many rows it has, and how many agents need you", () => {
		expect(bellLabel(0, 0)).toBe("No notifications");
		expect(bellLabel(1, 0)).toBe("1 notification");
		expect(bellLabel(13, 5)).toBe("13 notifications, 5 agents need you");
		// Cleared rows leave the agents waiting.
		expect(bellLabel(0, 1)).toBe("No notifications, 1 agent needs you");
		// With Show the badge off the bell has no count to say.
		expect(bellLabel(null, 0)).toBe("Notifications");
	});
});
