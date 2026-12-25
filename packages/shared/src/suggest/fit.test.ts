// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { nextWord, restOf } from "./fit";

const suggestion = { typed: "", text: "yes, push it to dev" };

describe("restOf", () => {
	it("gives what's left while you type along, whatever the capitals", () => {
		expect(restOf(suggestion, "")).toBe("yes, push it to dev");
		expect(restOf(suggestion, "Yes, p")).toBe("ush it to dev");
	});

	it("gives nothing once you type something else or all of it", () => {
		expect(restOf(suggestion, "yes please")).toBeNull();
		expect(restOf(suggestion, "yes, push it to dev")).toBeNull();
		expect(restOf({ typed: "", text: "yes " }, "yes")).toBeNull();
	});

	it("still fits when you take back a part of what was typed", () => {
		expect(restOf({ typed: "yes, but ", text: "wait" }, "yes")).toBe(", but wait");
	});
});

describe("nextWord", () => {
	it("takes one word with the space before it", () => {
		expect(nextWord("yes, push it")).toBe("yes,");
		expect(nextWord(" push it")).toBe(" push");
		expect(nextWord("it")).toBe("it");
	});
});
