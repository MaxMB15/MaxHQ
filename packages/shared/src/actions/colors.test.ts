// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { contrast, parseColor } from "../theme/contrast";
import { pickVars, textTone } from "./colors";
import { DEFAULT_PROMPT_PREFS } from "./settings";

const GROUNDS = { dark: "#0f1217", light: "#ffffff" } as const;

const reads = (text: string, ground: string) => contrast(parseColor(text)!, parseColor(ground)!);

describe("prompt colors", () => {
	it("leaves the defaults to the themes' own tones", () => {
		const vars = pickVars(DEFAULT_PROMPT_PREFS, GROUNDS);
		expect(Object.values(vars).every((value) => value === null)).toBe(true);
		expect(Object.keys(vars).sort()).toEqual([
			"--pick-action-dark",
			"--pick-action-light",
			"--pick-action-text-dark",
			"--pick-action-text-light",
			"--pick-question-dark",
			"--pick-question-light",
			"--pick-question-text-dark",
			"--pick-question-text-light",
		]);
	});

	it("sets a swatch in each theme's own shade, and a custom color in both", () => {
		const vars = pickVars(
			{ ...DEFAULT_PROMPT_PREFS, question: "blue", action: "#ff00aa" },
			GROUNDS
		);
		expect(vars["--pick-question-dark"]).toBe("#4692f6");
		expect(vars["--pick-question-light"]).toBe("#0b67d6");
		expect(vars["--pick-action-dark"]).toBe("#ff00aa");
		expect(vars["--pick-action-light"]).toBe("#ff00aa");
	});

	it("makes words in any picked color readable on each theme's ground", () => {
		for (const color of ["#ffcc00", "#202020", "#ff00aa", "#3fc1c9", "#0000ff"]) {
			expect(
				reads(textTone(color, "dark", GROUNDS.dark), GROUNDS.dark)
			).toBeGreaterThanOrEqual(4.5);
			expect(
				reads(textTone(color, "light", GROUNDS.light), GROUNDS.light)
			).toBeGreaterThanOrEqual(4.5);
		}
	});

	it("keeps a tone close to the color it came from", () => {
		// The default green, mixed as little as it needs, as its own text tone is.
		expect(textTone("#3fb37f", "dark", GROUNDS.dark)).toBe("#95d5b9");
		expect(textTone("not a color", "dark", GROUNDS.dark)).toBe("not a color");
	});
});
