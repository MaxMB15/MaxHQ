// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { languagesText, partDone } from "./wording";

describe("what a speech model knows, in words", () => {
	it("names the one language, or the app's own of many", () => {
		expect(languagesText(["en"])).toBe("English only");
		expect(languagesText(["bg", "nl", "en", "de", "fr", "es"])).toBe(
			"6 languages, with English, Dutch, German, French and Spanish"
		);
		expect(languagesText(["ja", "ko"])).toBe("2 languages");
		expect(languagesText([])).toBeNull();
	});

	it("says how far a download is, also before it knows its size", () => {
		expect(partDone({ done: 0, total: 0 })).toBe(0);
		expect(partDone({ done: 1, total: 4 })).toBe(0.25);
		expect(partDone({ done: 5, total: 4 })).toBe(1);
	});
});
