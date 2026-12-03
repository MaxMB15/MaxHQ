// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { listLineOf } from "./lists";

describe("listLineOf", () => {
	it("reads bullets, numbers, tasks, quotes and indents", () => {
		expect(listLineOf("- a")).toMatchObject({ marker: "- ", width: 2, contentStart: 2 });
		expect(listLineOf("12. a")).toMatchObject({ marker: "12. ", number: "12", width: 4 });
		expect(listLineOf("1) a")).toMatchObject({ marker: "1) ", width: 3 });
		expect(listLineOf("  * [x] a")).toMatchObject({
			indent: 2,
			task: true,
			width: 2,
			contentStart: 8,
		});
		expect(listLineOf("> + a")).toMatchObject({ quote: "> ", indentEnd: 2, contentStart: 4 });
		expect(listLineOf("\t- a")).toMatchObject({ indent: 4 });
	});

	it("leaves out what only looks like a list", () => {
		for (const line of ["-", "-a", "plain", "- - -", "* * *", "1.a", "1234567890. a", "#"])
			expect(listLineOf(line)).toBeNull();
	});
});
