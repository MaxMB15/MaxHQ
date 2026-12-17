// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CHECK_FILES_MOST } from "../bindings";
import type { DataSource } from "../data/source";
import { codeFilesIn } from "./code-files";
import { askFiles, clearFileChecks, codesThere } from "./file-checks";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
	clearFileChecks();
	vi.useRealTimers();
});

/** A device with these files, which counts what it's asked. */
const device = (...files: string[]) => {
	const checkFiles = vi.fn<DataSource["checkFiles"]>(async (_agent, paths) =>
		paths.filter((path) => files.includes(path))
	);
	return { checkFiles };
};

const gather = () => vi.advanceTimersByTimeAsync(100);

const there = (agent: string, ...codes: string[]) =>
	codesThere(agent, codeFilesIn(codes.map((code) => `\`${code}\``).join(" ")))
		.split("\n")
		.filter(Boolean);

describe("checking files", () => {
	it("asks once for what every row names in a moment, for each agent", async () => {
		const source = device("a.ts");
		askFiles(source, "a1", ["a.ts", "b.ts"]);
		askFiles(source, "a1", ["b.ts", "c.ts"]);
		askFiles(source, "a2", ["a.ts"]);
		expect(source.checkFiles).not.toHaveBeenCalled();
		await gather();
		expect(source.checkFiles.mock.calls).toEqual([
			["a1", ["a.ts", "b.ts", "c.ts"]],
			["a2", ["a.ts"]],
		]);
		expect(there("a1", "a.ts:3", "b.ts")).toEqual(["a.ts:3"]);
		expect(there("a3", "a.ts")).toEqual([]);
	});

	it("sends no more at once than maxd takes", async () => {
		const source = device();
		askFiles(
			source,
			"a1",
			Array.from({ length: CHECK_FILES_MOST + 1 }, (_, n) => `${n}.ts`)
		);
		await gather();
		expect(source.checkFiles.mock.calls.map(([, paths]) => paths.length)).toEqual([
			CHECK_FILES_MOST,
			1,
		]);
	});

	it("doesn't ask again about a file that's there, or one on its way", async () => {
		let answer: (there: string[]) => void = () => {};
		const checkFiles = vi.fn<DataSource["checkFiles"]>(
			() => new Promise<string[]>((resolve) => (answer = resolve))
		);
		askFiles({ checkFiles }, "a1", ["a.ts"]);
		await gather();
		askFiles({ checkFiles }, "a1", ["a.ts"]);
		await gather();
		expect(checkFiles).toHaveBeenCalledTimes(1);
		answer(["a.ts"]);
		await vi.advanceTimersByTimeAsync(60_000);
		askFiles({ checkFiles }, "a1", ["a.ts"]);
		await gather();
		expect(checkFiles).toHaveBeenCalledTimes(1);
	});

	it("finds a file the agent wrote after it named it, and loses one that went", async () => {
		const source = device();
		askFiles(source, "a1", ["a.ts"]);
		await gather();
		expect(there("a1", "a.ts")).toEqual([]);
		source.checkFiles.mockResolvedValue(["a.ts"]);
		askFiles(source, "a1", ["a.ts"]);
		await gather();
		expect(source.checkFiles).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(5_000);
		askFiles(source, "a1", ["a.ts"]);
		await gather();
		expect(there("a1", "a.ts")).toEqual(["a.ts"]);
		source.checkFiles.mockResolvedValue([]);
		await vi.advanceTimersByTimeAsync(10 * 60_000);
		askFiles(source, "a1", ["a.ts"]);
		await gather();
		expect(there("a1", "a.ts")).toEqual([]);
	});

	it("keeps what it knows when the device is away or too old to say", async () => {
		const source = device("a.ts");
		askFiles(source, "a1", ["a.ts"]);
		await gather();
		await vi.advanceTimersByTimeAsync(10 * 60_000);
		source.checkFiles.mockRejectedValueOnce(new Error("away"));
		askFiles(source, "a1", ["a.ts", "b.ts"]);
		await gather();
		expect(there("a1", "a.ts", "b.ts")).toEqual(["a.ts"]);
		source.checkFiles.mockResolvedValueOnce(null);
		askFiles(source, "a2", ["a.ts"]);
		await gather();
		expect(there("a2", "a.ts")).toEqual([]);
	});
});
