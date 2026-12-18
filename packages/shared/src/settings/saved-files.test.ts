// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { SAVED_FILES_DEFAULTS } from "../bindings";

import {
	filledSavedFiles,
	sameSavedFiles,
	savedFilesHint,
	savedFilesRows,
	savedSpaceText,
} from "./saved-files";

const DEFAULTS = filledSavedFiles(undefined);

describe("the settings for saved files", () => {
	it("are on for 50,000 files, 30 days and 2 GB until a device says otherwise", () => {
		expect(DEFAULTS).toEqual({ on: true, max_files: 50_000, keep_days: 30, max_mib: 2048 });
		expect(DEFAULTS).toEqual(SAVED_FILES_DEFAULTS);
		expect(filledSavedFiles({ on: false }).keep_days).toBe(30);
	});

	it("offer the usual choices and one set elsewhere", () => {
		const rows = savedFilesRows({ ...DEFAULTS, keep_days: 45, max_mib: 3072 });
		const labels = rows.map((row) => row.options.map((option) => option.label));
		expect(labels).toEqual([
			["10,000 files", "25,000 files", "50,000 files", "100,000 files", "250,000 files"],
			[
				"7 days",
				"14 days",
				"30 days",
				"45 days",
				"60 days",
				"90 days",
				"180 days",
				"365 days",
			],
			["512 MB", "1 GB", "2 GB", "3 GB", "5 GB", "10 GB", "20 GB"],
		]);
	});

	it("differ by each of them", () => {
		expect(sameSavedFiles({}, DEFAULTS)).toBe(true);
		for (const change of [{ on: false }, { max_files: 1 }, { keep_days: 1 }, { max_mib: 1 }])
			expect(sameSavedFiles(DEFAULTS, { ...DEFAULTS, ...change })).toBe(false);
	});

	it("say where the copies are, what puts them back, and that a Mac's backups skip them", () => {
		expect(savedFilesHint("Mac", "macos")).toMatch(
			/on Mac and never leave that device\. Edit from here .* can put them back\..*Time Machine/
		);
		expect(savedFilesHint("Mac", "macos")).not.toMatch(/can't put them back/);
		expect(savedFilesHint("devbox", "linux")).not.toContain("Time Machine");
	});
});

describe("what saved files take", () => {
	it("reads as a size and the agents it's for", () => {
		const text = (bytes: number, agents: number) =>
			savedSpaceText({ bytes, agents, turns: agents });
		expect(text(0, 0)).toBe("Nothing is saved.");
		expect(text(24_600_000, 1)).toBe("25 MB for 1 agent");
		expect(text(1_340_000_000, 6)).toBe("1.3 GB for 6 agents");
		expect(text(24_600_000, 0)).toBe("25 MB");
	});
});
