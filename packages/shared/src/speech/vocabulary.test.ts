// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { DEVELOPER_WORDS, MOST_WORDS, vocabulary } from "./vocabulary";

describe("the words a recording should get right", () => {
	it("puts yours first, then the names around it, then the ones developers say", () => {
		const words = vocabulary({
			yours: ["Quietmark"],
			names: ["src/lib/useProjects.tsx", "feat/speech"],
		});
		expect(words.slice(0, 3)).toEqual(["Quietmark", "useProjects.tsx", "speech"]);
		expect(words).toHaveLength(3 + DEVELOPER_WORDS.length);
	});

	it("takes your spelling of a word it knows, once", () => {
		const words = vocabulary({ yours: ["Kubectl"], names: [] });
		expect(words.filter((word) => word.toLowerCase() === "kubectl")).toEqual(["Kubectl"]);
	});

	it("leaves out what can't be said, and stops at the most it takes", () => {
		const names = Array.from({ length: 500 }, (_, n) => `file-${n}.ts`);
		const words = vocabulary({ yours: ["", "x", "two\nlines", "a".repeat(80)], names });
		expect(words[0]).toBe("file-0.ts");
		expect(words).toHaveLength(MOST_WORDS);
	});
});
