// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { afterEach, describe, expect, it } from "vitest";

import type { RewindBy, RewindFile, RewindFiles, RewoundFiles } from "../bindings";
import { REWIND_LEFT, REWIND_STAYS } from "../data/mock-rewind-files";
import { setLanguageChoice } from "../i18n";
import {
	type FileLists,
	fileSections,
	filesLine,
	filesStayWhy,
	filesSummary,
	fileWhy,
	firstTicks,
	hasAllTick,
	leftWhy,
	pickOf,
	putBackLabel,
	rewoundNote,
	tickAll,
	tickedCount,
	tickFile,
	tickRest,
	toldWords,
	unsavedWhy,
	worthTelling,
} from "./rewind-files";

afterEach(() => setLanguageChoice("en"));

const TURNS: RewindBy = { who: "turns" };

const file = (id: number, path: string, over: Partial<RewindFile> = {}): RewindFile => ({
	id,
	path,
	change: "change",
	by: TURNS,
	edited: true,
	...over,
});

const LISTS: FileLists = {
	kind: "changed",
	list: "list-1",
	back: {
		count: 3,
		files: [
			file(0, "src/meter.rs"),
			file(1, "Cargo.lock", { edited: false }),
			file(2, "docs/old.md", { change: "make" }),
		],
	},
	ask: {
		count: 3,
		files: [
			file(3, "README.md", { by: { who: "since" } }),
			file(4, "src/poll.rs", {
				by: { who: "others", agents: [{ agent: "a2", title: "HDR tone mapping" }] },
			}),
			file(5, "tests/meter.rs", { change: "remove", by: { who: "unknown" }, edited: false }),
		],
	},
	unsaved: {
		count: 2,
		files: [
			{ path: ".env.local", why: "secret" },
			{ path: "dist/a.js", why: "ignored" },
		],
	},
};

// A first list with more files than it names.
const MANY: FileLists = { ...LISTS, back: { ...LISTS.back, count: 1_240 } };

describe("which files are ticked", () => {
	it("starts with the ones only the agent's turns changed, never one that may hold other work", () => {
		const ticks = firstTicks(LISTS);
		expect([...ticks.ticked].sort()).toEqual([0, 1, 2]);
		expect(tickedCount(LISTS, ticks)).toBe(3);
		expect(tickedCount(MANY, firstTicks(MANY))).toBe(1_240);
		expect(pickOf(LISTS, ticks)).toEqual({ list: "list-1", back: true, except: [], also: [] });
	});

	it("ticks and unticks one at a time, and asks maxd for just those", () => {
		const some = tickFile(tickFile(firstTicks(MANY), 1, false), 4, true);
		expect(tickedCount(MANY, some)).toBe(1_240);
		expect(pickOf(MANY, some)).toEqual({ list: "list-1", back: true, except: [1], also: [4] });
		const named = tickRest(some, false);
		expect(tickedCount(MANY, named)).toBe(3);
		expect(pickOf(MANY, named)).toEqual({
			list: "list-1",
			back: false,
			except: [],
			also: [0, 2, 4],
		});
	});

	it("unticks all with the tick above, and ticks only the first ones again", () => {
		const asked = tickFile(firstTicks(LISTS), 3, true);
		const none = tickAll(LISTS, asked);
		expect(tickedCount(LISTS, none)).toBe(0);
		// The lists still go, so the agent learns which files stayed.
		expect(pickOf(LISTS, none)).toEqual({ list: "list-1", back: false, except: [], also: [] });
		expect(putBackLabel(LISTS, none)).toBe("Put 3 files back");
		const again = tickAll(LISTS, none);
		expect(again.ticked.has(3)).toBe(false);
		expect(tickedCount(LISTS, again)).toBe(3);
		expect(putBackLabel(LISTS, tickFile(again, 0, false))).toBe("Put 2 files back");
		expect(putBackLabel(LISTS, tickFile(tickAll(LISTS, again), 4, true))).toBe(
			"Put 1 file back"
		);
	});

	it("has no tick above when only files that may hold other work changed, until you tick one", () => {
		const asked: FileLists = { ...LISTS, back: { count: 0, files: [] } };
		const ticks = firstTicks(asked);
		expect(hasAllTick(asked, ticks)).toBe(false);
		expect(filesSummary(asked, ticks)).toEqual([
			"The files stay as they are.",
			"3 files that may hold someone else's work go back only if you tick them.",
		]);
		expect(hasAllTick(asked, tickFile(ticks, 5, true))).toBe(true);
		expect(hasAllTick(LISTS, tickAll(LISTS, firstTicks(LISTS)))).toBe(true);
	});
});

describe("what the dialog says of the files", () => {
	it("says the files stay, and why, when none can go back", () => {
		const said = REWIND_STAYS.map((why) =>
			filesLine({ kind: "stay", why } as RewindFiles, "devbox")
		);
		for (const line of said) expect(line).toMatch(/^The files stay as they are\. \S/);
		expect(new Set(said).size).toBe(said.length);
		expect(filesStayWhy({ kind: "too_many", files: 112_480 }, "devbox")).toBe(
			"The checkout has 112,480 files, more than devbox saves."
		);
		expect(
			filesStayWhy(
				{
					kind: "working",
					agents: [
						{ agent: "a2", title: "HDR tone mapping" },
						{ agent: "a3", title: null },
					],
				},
				"devbox"
			)
		).toBe(
			"HDR tone mapping and an agent that's gone work in the same checkout. The files can go back once they stop."
		);
		expect(filesStayWhy({ kind: "branch", then: "usage-cache", now: null }, "devbox")).toBe(
			"The checkout was on usage-cache then, and is on no branch now."
		);
		expect(filesLine(undefined, "devbox")).toBe(
			"The files stay as they are. Update maxd on devbox to put them back too."
		);
	});

	it("has no tick when the files are as they were, or none of them were saved", () => {
		const none = { count: 0, files: [] };
		const same: FileLists = { ...LISTS, back: none, ask: none, unsaved: none };
		expect(filesLine(same, "devbox")).toBe("The files are as they were before this message.");
		expect(filesLine({ ...same, unsaved: LISTS.unsaved }, "devbox")).toBe(
			"The files stay as they are. 2 files MaxHQ never saved stay as they are."
		);
		expect(filesLine(LISTS, "devbox")).toBeNull();
	});

	it("says a copy of now comes first, and what stays, only while some go back", () => {
		const [first, ...rest] = filesSummary(LISTS, tickFile(firstTicks(LISTS), 0, false));
		expect(first).toMatch(/^MaxHQ first saves the files as they are now, so Undo brings/);
		expect(first).toMatch(/changes at the last moment stays as it is, and MaxHQ names it\.$/);
		expect(rest).toEqual([
			"3 files that may hold someone else's work stay as they are.",
			"1 file you unticked stays as it is.",
			"2 files MaxHQ never saved stay as they are.",
		]);
		expect(filesSummary(LISTS, tickAll(LISTS, firstTicks(LISTS)))).toEqual([
			"The files stay as they are.",
		]);
	});

	it("lists each file with what going back does to it, and why it's where it is", () => {
		const sections = fileSections(MANY, tickFile(firstTicks(MANY), 4, true));
		expect(sections.map((one) => one.title)).toEqual([
			"Only this agent changed these",
			"Someone else may have changed these",
			"MaxHQ never saved these",
		]);
		const [back, ask, unsaved] = sections;
		expect(back!.rows.map(({ change, why, ticked }) => [change, why, ticked])).toEqual([
			["Changed", null, true],
			["Changed", "by a command, or by you", true],
			["Added", null, true],
		]);
		expect(back!.more).toEqual({ text: "And 1,237 more", tick: true, count: 1_237 });
		expect(ask!.rows.map(({ why, ticked }) => [why, ticked])).toEqual([
			["changed since", false],
			["changed while HDR tone mapping worked here too", true],
			["can't tell whose · by a command, or by you", false],
		]);
		expect(ask!.rows.at(-1)).toMatchObject({ change: "Deleted", removes: true });
		expect(unsaved!.rows).toEqual([
			expect.objectContaining({ id: null, why: "looks like a secret", ticked: false }),
			expect.objectContaining({ id: null, why: "git ignores it" }),
		]);
		expect(
			fileSections(
				{ ...LISTS, ask: { count: 203, files: LISTS.ask.files } },
				firstTicks(LISTS)
			)[1]!.more
		).toEqual({
			text: "And 200 more, which stay as they are",
			tick: null,
			count: 200,
		});
	});

	it("has words for every reason a file wasn't saved, and for a gone agent", () => {
		const whys = (
			["secret", "too_large", "repository", "ignored", "unreadable", "changing"] as const
		).map(unsavedWhy);
		expect(new Set(whys).size).toBe(6);
		const gone = file(9, "a", { by: { who: "others", agents: [{ agent: "x", title: null }] } });
		expect(fileWhy(gone)).toBe("changed while an agent that's gone worked here too");
	});

	it("agrees in the other languages too", () => {
		setLanguageChoice("de");
		expect(putBackLabel(LISTS, firstTicks(LISTS))).toBe("3 Dateien zurückholen");
		setLanguageChoice("fr");
		expect(putBackLabel(LISTS, tickFile(tickAll(LISTS, firstTicks(LISTS)), 4, true))).toBe(
			"Rétablir 1 fichier"
		);
	});
});

const rewound = (over: Partial<RewoundFiles> = {}): RewoundFiles => ({
	state: "done",
	put: 6,
	waiting: 0,
	left: { count: 0, files: [] },
	...over,
});

const LEFT = { count: 1, files: [{ path: "src/poll.rs", why: { kind: "changed" as const } }] };

describe("what came of the files", () => {
	it("says on the line how many went back, while it writes, and when maxd stopped halfway", () => {
		expect(rewoundNote(null)).toBe("The files stayed as they were.");
		expect(rewoundNote(rewound({ state: "writing", put: 2, waiting: 4 }))).toBe(
			"Putting 6 files back."
		);
		expect(rewoundNote(rewound({ state: "cut_short", put: 2, waiting: 4 }))).toBe(
			"MaxHQ stopped before the files were all back. 4 still wait."
		);
		expect(rewoundNote(rewound())).toBe("6 files went back.");
		expect(rewoundNote(rewound({ put: 1, left: LEFT }))).toBe(
			"1 file went back. 1 file stayed as it was."
		);
		expect(rewoundNote(rewound({ put: 0 }))).toBe("The files stayed as they were.");
	});

	it("has words for every reason a file stayed, and a change since undoing names you", () => {
		const said = REWIND_LEFT.map((why) => leftWhy(why, "back"));
		expect(new Set(said).size).toBe(said.length);
		expect(said.every((why) => why.length > 0)).toBe(true);
		expect(leftWhy({ kind: "changed" }, "back")).toBe("changed at the last moment");
		expect(leftWhy({ kind: "changed" }, "undo")).toBe("changed since you went back");
		expect(leftWhy({ kind: "kept", name: "x.new" }, "back")).toMatch(/beside it as x\.new$/);
	});

	it("names the files that stayed, in the answer", () => {
		expect(worthTelling(rewound())).toBe(false);
		expect(worthTelling(rewound({ left: LEFT }))).toBe(true);
		expect(worthTelling(rewound({ state: "cut_short" }))).toBe(true);
		const back = toldWords("back", rewound({ left: { ...LEFT, count: 3 } }));
		expect(back).toEqual({
			title: "Some files stayed as they were",
			went: "The conversation went back, and 6 files with it.",
			cut: null,
			heading: "These stayed as they were:",
			rows: [{ path: "src/poll.rs", why: "changed at the last moment" }],
			more: "And 2 more",
		});
		const undo = toldWords("undo", rewound({ put: 1, left: LEFT }));
		expect([undo.went, undo.rows[0]!.why]).toEqual([
			"The conversation is back, and 1 file with it.",
			"changed since you went back",
		]);
		expect(toldWords("back", rewound({ put: 0, left: LEFT })).went).toMatch(
			/the files you picked stayed/
		);
		const cut = toldWords("finish", rewound({ state: "cut_short" }));
		expect([cut.title, cut.heading]).toEqual(["Not all the files are back yet", null]);
		expect(cut.cut).toMatch(/^MaxHQ stopped/);
	});
});
