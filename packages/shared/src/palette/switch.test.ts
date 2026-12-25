// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { startSwitch, stepSwitch, type Switch } from "./switch";

const picked = ({ agents, at }: Switch) => agents[at];

describe("going round the agents you opened last", () => {
	it("starts on the one before, and goes further back and round", () => {
		const first = startSwitch(["a", "b", "c"], "a", 1)!;
		expect(picked(first)).toBe("b");
		const second = stepSwitch(first, 1);
		expect(picked(second)).toBe("c");
		expect(picked(stepSwitch(second, 1))).toBe("a");
		expect(picked(stepSwitch(first, -1))).toBe("a");
	});

	it("starts on the oldest when it goes back", () => {
		expect(picked(startSwitch(["a", "b", "c"], "a", -1)!)).toBe("c");
	});

	it("puts the agent you're on first wherever the list has it", () => {
		expect(startSwitch(["b", "a"], "a", 1)).toEqual({ agents: ["a", "b"], at: 1 });
	});

	it("starts on the newest with no agent in view, and has nowhere to go with one alone", () => {
		expect(picked(startSwitch(["a", "b"], null, 1)!)).toBe("a");
		expect(startSwitch(["a"], "a", 1)).toBeNull();
		expect(startSwitch([], null, 1)).toBeNull();
	});
});
