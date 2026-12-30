// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { lastLines } from "../terminal/output";
import { tailOf } from "./live-output";

describe("a running output's last lines", () => {
	it("are the ones a read of all of it gives", () => {
		for (const text of ["", "a", "a\n", "a\nb", "a\nb\nc\n", "a\n\n\nb\n", "a\n\n", "\na"])
			for (const count of [1, 2, 3, 9])
				expect(tailOf(text, count), `${JSON.stringify(text)}, ${count}`).toBe(
					lastLines(text, count).text
				);
	});

	it("keep only the end of a line that never ends", () => {
		const bar = Array.from({ length: 5000 }, (_, i) => `\r${i} of 5000`).join("");
		const tail = tailOf(bar, 9);
		expect(tail.length).toBeLessThan(10_000);
		expect(tail.endsWith("\r4999 of 5000")).toBe(true);
	});
});
