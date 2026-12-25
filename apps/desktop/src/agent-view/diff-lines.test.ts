// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { afterEach, expect, it } from "vitest";

import { drawnLines, lineKey, linesInOrder } from "./diff-lines";

afterEach(() => document.body.replaceChildren());

const line = (number: number, type: string, place: string) =>
	`<div data-line="${number}" data-line-type="${type}" data-line-index="${place}">x</div>`;

// A diff as the library draws it, in a shadow root of its own.
const diff = (html: string): Element => {
	const row = document.createElement("section");
	const host = document.createElement("diffs-container");
	host.attachShadow({ mode: "open" }).innerHTML = `<pre>${html}</pre>`;
	row.append(host);
	document.body.append(row);
	return row;
};

const keys = (row: Element) => linesInOrder(row).map(({ spot }) => lineKey(spot));

it("reads one column from the top down, each line on the side it's on", () => {
	const row = diff(
		`<code data-code data-unified>${line(3, "context", "2,2")}${line(4, "change-deletion", "3,3")}${line(4, "change-addition", "4,3")}</code>`
	);
	expect(keys(row)).toEqual(["new:3", "old:4", "new:4"]);
	expect(drawnLines(row).map(({ change }) => change)).toEqual([null, "removed", "added"]);
	expect(drawnLines(document.createElement("div"))).toEqual([]);
});

it("reads side by side once a line, the new file's where both have it", () => {
	const row = diff(
		`<code data-code data-deletions>${line(3, "context", "2,2")}${line(4, "change-deletion", "3,3")}</code>` +
			`<code data-code data-additions>${line(9, "context", "2,2")}${line(10, "change-addition", "4,3")}</code>`
	);
	expect(keys(row)).toEqual(["new:9", "old:4", "new:10"]);
	// Find lights a line on both sides.
	expect(drawnLines(row).map(({ spot }) => lineKey(spot))).toEqual([
		"old:3",
		"old:4",
		"new:9",
		"new:10",
	]);
});
