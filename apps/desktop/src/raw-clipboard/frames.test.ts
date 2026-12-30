// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { beforeAll, describe, expect, it } from "vitest";

import { copyForm, followCopyForm } from "./frames";

/** Copies what's selected in the frame, and gives what the clipboard got. */
const copy = () => {
	const got = new Map<string, string>();
	const event = new Event("copy", { bubbles: true, cancelable: true });
	Object.defineProperty(event, "clipboardData", {
		value: { setData: (type: string, text: string) => got.set(type, text) },
	});
	document.body.dispatchEvent(event);
	return { taken: event.defaultPrevented, got: Object.fromEntries(got) };
};

const tell = (data: unknown, source: Window | null = window.parent) =>
	window.dispatchEvent(new MessageEvent("message", { data, source }));

describe("a copy inside a frame", () => {
	beforeAll(() => {
		document.body.innerHTML = "<p>Some <b>bold</b> words</p>";
		window.getSelection()!.selectAllChildren(document.body);
		// The frame's page is written anew, and listens again.
		followCopyForm();
		followCopyForm();
	});

	it("puts the words alone on the clipboard, and all of it once the app says so", () => {
		expect(copy()).toEqual({ taken: true, got: { "text/plain": "Some bold words" } });
		tell(copyForm("formatted"));
		expect(copy()).toEqual({ taken: false, got: {} });
		tell(copyForm("raw"), null);
		expect(copy().taken).toBe(false);
		tell(copyForm("raw"));
		expect(copy().taken).toBe(true);
	});

	it("leaves a copy the page filled in, and one with nothing selected", () => {
		const own = (event: Event) => event.preventDefault();
		document.addEventListener("copy", own);
		expect(copy().got).toEqual({});
		document.removeEventListener("copy", own);
		window.getSelection()!.removeAllRanges();
		expect(copy().taken).toBe(false);
	});
});
