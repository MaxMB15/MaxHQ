// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import {
	indexPalette,
	type PaletteEntry,
	type PaletteSource,
	readQuery,
	searchPalette,
} from "./rank";

const entry = (
	title: string,
	detail = "",
	over: Partial<PaletteEntry<string>> = {}
): PaletteEntry<string> => ({ key: title, title, detail, terms: [], target: title, ...over });

const find = (sources: readonly PaletteSource<string>[], text: string) =>
	searchPalette(indexPalette(sources), readQuery(text)).map((group) => [
		group.id,
		...group.entries.map((hit) => hit.target),
	]);

const AGENTS: PaletteSource<string> = {
	id: "agent",
	entries: [
		entry("Update the deploy docs", "Comet · devbox · docs/deploy"),
		entry("Redeploy nightly", "Comet · Mac"),
		entry("Deploy script", "Mosaïc · Mac · fix/settle"),
		entry("Tile cache", "Mosaïc · devbox"),
	],
};
const COMMANDS: PaletteSource<string> = {
	id: "command",
	entries: [entry("New agent"), entry("Settle", "Tile cache"), entry("Split right")],
};

describe("reading the search field", () => {
	it("splits words, and takes a leading > as commands only", () => {
		expect(readQuery("  Café tile ")).toEqual({ commandsOnly: false, words: ["cafe", "tile"] });
		expect(readQuery(" >split")).toEqual({ commandsOnly: true, words: ["split"] });
		expect(readQuery(">")).toEqual({ commandsOnly: true, words: [] });
		expect(readQuery("a > b").commandsOnly).toBe(false);
	});
});

describe("searching the palette", () => {
	it("puts a title that starts with the word first, then a word of it, then inside one", () => {
		expect(find([AGENTS], "deploy")).toEqual([
			["agent", "Deploy script", "Update the deploy docs", "Redeploy nightly"],
		]);
	});

	it("needs every word, in the title or beside it, without case or accents", () => {
		expect(find([AGENTS], "mosaic DEVBOX")).toEqual([["agent", "Tile cache"]]);
		expect(find([AGENTS], "tile comet")).toEqual([]);
	});

	it("puts the group with the best match first", () => {
		expect(find([AGENTS, COMMANDS], "settle")).toEqual([
			["command", "Settle"],
			["agent", "Deploy script"],
		]);
		expect(find([AGENTS, COMMANDS], "tile")).toEqual([
			["agent", "Tile cache"],
			["command", "Settle"],
		]);
	});

	it("keeps only the commands after >, all of them with no words", () => {
		expect(find([AGENTS, COMMANDS], ">")).toEqual([
			["command", "New agent", "Settle", "Split right"],
		]);
		expect(find([AGENTS, COMMANDS], "> tile")).toEqual([["command", "Settle"]]);
	});

	it("shows the first matching entry of those that share a key", () => {
		const device: PaletteSource<string> = {
			id: "setting",
			entries: [
				entry("devbox", "", { key: "devbox", target: "top" }),
				entry("devbox", "", { key: "devbox", terms: ["Idle agents"], target: "memory" }),
				entry("devbox", "", { key: "devbox", terms: ["Idle shells"], target: "terminals" }),
			],
		};
		expect(find([device], "devbox")).toEqual([["setting", "top"]]);
		expect(find([device], "idle")).toEqual([["setting", "memory"]]);
		expect(find([device], "shells")).toEqual([["setting", "terminals"]]);
	});

	it("shows the first few of many and says how many matched", () => {
		const entries = Array.from({ length: 30 }, (_, at) => entry(`Agent ${at}`));
		const [group] = searchPalette(indexPalette([{ id: "agent", entries }]), readQuery("agent"));
		expect(group?.entries.map((hit) => hit.target)).toEqual(
			entries.slice(0, 10).map((hit) => hit.title)
		);
		expect(group?.total).toBe(30);
	});

	it("searches 500 agents well inside a frame", () => {
		const entries = Array.from({ length: 500 }, (_, at) =>
			entry(
				`Fix the ${at % 7 ? "tile" : "subtitle"} cache in part ${at}`,
				`Project ${at % 20} · device-${at % 5} · feat/branch-number-${at}`
			)
		);
		const index = indexPalette([{ id: "agent", entries }]);
		// The quickest of a few, since a busy machine can hold any one of them up.
		const times = ["t", "ti", "tile part", "branch 49", "nothing has this"].map((text) =>
			Math.min(
				...Array.from({ length: 5 }, () => {
					const start = performance.now();
					searchPalette(index, readQuery(text));
					return performance.now() - start;
				})
			)
		);
		expect(Math.max(...times)).toBeLessThan(8);
	});
});
