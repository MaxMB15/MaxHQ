// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { stepsExample, stepsShownOf } from "./steps";

describe("how much of a finished turn shows", () => {
	it("is everything until you pick another", () => {
		expect(stepsShownOf(null)).toBe("all");
		expect(stepsShownOf("answers")).toBe("all");
		expect(stepsShownOf("answer")).toBe("answer");
	});

	it("comes with an example of what each choice leaves", () => {
		const looks = (shown: Parameters<typeof stepsExample>[0]) =>
			stepsExample(shown).map((line) => line.look);
		expect(looks("all")).toEqual(["you", "step", "agent", "step", "agent"]);
		expect(looks("messages")).toEqual(["you", "fold", "agent", "agent"]);
		expect(looks("answer")).toEqual(["you", "fold", "agent"]);
		expect(stepsExample("answer")[1]?.text).toBe("Worked for 6 min · 3 steps");
	});
});
