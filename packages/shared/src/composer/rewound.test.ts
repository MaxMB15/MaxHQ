// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { Segment } from "../pills/draft";
import { putBefore, rewoundTo, takenBack, typedUnder } from "./rewound";

const text = (words: string): Segment => ({ type: "text", text: words });
const file: Segment = { type: "pill", pill: { type: "attachment", key: "file-1" } };

describe("a message back in the box", () => {
	it("is all there is when you typed nothing", () => {
		expect(putBefore([text("Fix it")], [])).toEqual([text("Fix it")]);
		expect(putBefore([text("Fix it")], [text(" \n")])).toEqual([text("Fix it")]);
	});

	it("goes before what you typed, an empty line apart", () => {
		expect(putBefore([text("See "), file], [text("And the header")])).toEqual([
			text("See "),
			file,
			text("\n\nAnd the header"),
		]);
	});

	it("comes out again only while the box is as it was left", () => {
		const before = [text("And the header")];
		const left = putBefore([text("Fix it")], before);
		const rewound = rewoundTo(null, before, left);
		expect(takenBack(rewound, putBefore([text("Fix it")], before))).toBe(before);
		expect(takenBack(rewound, [text("Fix it now\n\nAnd the header")])).toBeNull();
		expect(takenBack(rewoundTo(null, before, [file]), [text("file")])).toBeNull();
		expect(takenBack(null, left)).toBeNull();
	});

	it("makes way for the message of a rewind further back, and returns with its undo", () => {
		const typed = [text("And the header")];
		const first = rewoundTo(null, typed, putBefore([text("Fix it")], typed));
		expect(typedUnder(first, first.left)).toBe(typed);
		const second = rewoundTo(first, first.left, putBefore([text("Look at it")], typed));
		expect(takenBack(second, second.left)).toBe(first.left);
		expect(second.earlier).toBe(first);

		// Once you changed it, it's yours and stays.
		const changed = [text("Fix it now")];
		expect(typedUnder(first, changed)).toBe(changed);
		expect(rewoundTo(first, changed, [file]).earlier).toBeNull();
	});
});
