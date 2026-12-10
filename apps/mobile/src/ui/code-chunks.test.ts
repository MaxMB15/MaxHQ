// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { CHUNK_CELLS, CHUNK_LINES, codeChunks, coloredChunks, plainChunks } from "./code-chunks";

const numbered = (count: number, width = 20): string[] =>
	Array.from({ length: count }, (_, i) => `line ${i} `.padEnd(width, "x"));

const length = (line: string) => line.length;

// What each text would draw: its lines, and lines times the widest.
const size = (chunk: readonly string[]) => ({
	lines: chunk.length,
	cells: chunk.length * Math.max(...chunk.map(length)),
});

describe("codeChunks", () => {
	it("keeps short code as one text", () => {
		const lines = numbered(12);
		expect(codeChunks(lines, length)).toEqual([lines]);
	});

	it("keeps empty code as one empty text", () => {
		expect(plainChunks("")).toEqual([""]);
	});

	it("splits long code into runs of lines", () => {
		const lines = numbered(250);
		const chunks = codeChunks(lines, length);
		expect(chunks.map((chunk) => chunk.length)).toEqual([CHUNK_LINES, CHUNK_LINES, 50]);
		expect(chunks.flat()).toEqual(lines);
	});

	it("gives a block with a very long line shorter runs", () => {
		// A pasted log or JSON line: the block scrolls sideways to its width.
		const lines = numbered(300);
		lines[150] = "x".repeat(1000);
		const chunks = codeChunks(lines, length);
		expect(chunks.flat()).toEqual(lines);
		for (const chunk of chunks) {
			expect(size(chunk).lines).toBeLessThanOrEqual(CHUNK_LINES);
			expect(size(chunk).cells).toBeLessThanOrEqual(CHUNK_CELLS);
		}
		const wide = chunks.find((chunk) => chunk.includes(lines[150]!));
		expect(wide?.length).toBeLessThanOrEqual(CHUNK_CELLS / 1000);
	});

	it("draws a line wider than a run allows on its own", () => {
		const long = "y".repeat(CHUNK_CELLS * 2);
		const lines = ["before", long, "after"];
		expect(codeChunks(lines, length)).toEqual([["before"], [long], ["after"]]);
	});

	it("never ends a run on an empty line", () => {
		const lines = numbered(260);
		lines[CHUNK_LINES - 1] = "";
		lines[CHUNK_LINES] = "";
		lines[2 * CHUNK_LINES - 1] = "";
		const chunks = codeChunks(lines, length);
		expect(chunks.flat()).toEqual(lines);
		for (const chunk of chunks.slice(0, -1)) expect(chunk.at(-1)).not.toBe("");
		expect(chunks[0]).toHaveLength(CHUNK_LINES + 2);
	});

	it("keeps empty lines at the start and the end", () => {
		const lines = ["", "", ...numbered(150), "", ""];
		const chunks = codeChunks(lines, length);
		expect(chunks.flat()).toEqual(lines);
		expect(chunks[0]!.slice(0, 2)).toEqual(["", ""]);
		expect(chunks.at(-1)!.slice(-2)).toEqual(["", ""]);
	});
});

describe("coloredChunks", () => {
	it("measures a line by its tokens, and one without any as empty", () => {
		const lines = Array.from({ length: 120 }, (_, i) =>
			i === 99 ? [] : [{ content: `token ${i}` }, { content: " more" }]
		);
		const chunks = coloredChunks(lines);
		expect(chunks.flat()).toEqual(lines);
		expect(chunks.map((chunk) => chunk.length)).toEqual([CHUNK_LINES + 1, 19]);
	});

	it("gives a very long colored line a short run", () => {
		const wide = [{ content: "a".repeat(600) }, { content: "b".repeat(600) }];
		const lines = [...Array.from({ length: 40 }, () => [{ content: "short" }]), wide];
		const chunks = coloredChunks(lines);
		expect(chunks.flat()).toEqual(lines);
		expect(chunks.at(-1)).toEqual([wide]);
	});
});

describe("plainChunks", () => {
	it("gives back the code when joined by line breaks", () => {
		const code = ["", ...numbered(230, 60), "", "\tend", ""].join("\n");
		const chunks = plainChunks(code);
		expect(chunks.length).toBeGreaterThan(1);
		expect(chunks.join("\n")).toBe(code);
	});
});
