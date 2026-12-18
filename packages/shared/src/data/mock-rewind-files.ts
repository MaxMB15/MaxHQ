// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The files of a sample agent that goes back to a message: which ones aren't
// as they were, who changed each, and what becomes of the ones you pick. Each
// sample agent shows another side of it:
//
// - Most have a few files in every list, the agent's own edits among them.
// - "Sidebar sort order" has more files than the lists name.
// - "Bindings check" has every file as it was.
// - "Prepare the launch" has maxd stop halfway once you go back with files,
//   so its line offers to carry on or undo.
// - Agents in a container, and those in `STAYS`, have none that can go back,
//   each for a reason of its own.
//
// A file you pick from the ones that stay at first has changed once more by
// the time you go back, so it's named as one that stayed. Undoing leaves one
// file behind too, the first that went back, for the same reason.

import type {
	Agent,
	AgentId,
	Entity,
	RewindBy,
	RewindChange,
	RewindFile,
	RewindFileList,
	RewindFiles,
	RewindFilesStay,
	RewindLeftWhy,
	RewindPick,
	RewindStays,
	RewindUnsavedWhy,
	RewoundFiles,
	TimelineItem,
} from "../bindings";
import { LAUNCH } from "./mock-started";

/** The sample agent whose files went further than the lists name. */
export const MANY_FILES_AGENT: AgentId = "agent-sidebar-sort";
/** The sample agent whose files are all as they were. */
export const SAME_FILES_AGENT: AgentId = "agent-bindings";
/** The sample agent whose files stop halfway back. */
export const CUT_SHORT_AGENT: AgentId = LAUNCH;

/** How many files a list names, as maxd cuts it. */
const NAMED = 200;

/** The sample agents whose files stay, with why. */
const STAYS: Readonly<Record<AgentId, RewindFilesStay>> = {
	"agent-m0-review": { kind: "no_save" },
	"agent-license-check": { kind: "branch", then: "license-check", now: "main" },
	"agent-font-fallback": {
		kind: "working",
		agents: [{ agent: "agent-hdr", title: "HDR tone mapping" }],
	},
	"agent-cursor-seek": { kind: "under_way", what: "rebase" },
};

/** Every reason files can stay for, to try the words for each. */
export const REWIND_STAYS: readonly RewindFilesStay[] = [
	{ kind: "container" },
	{ kind: "no_checkout" },
	{ kind: "off" },
	{ kind: "needs_yes" },
	{ kind: "no_save" },
	{ kind: "saving" },
	{ kind: "too_many", files: 112_480 },
	{ kind: "too_many", files: null },
	{ kind: "no_room" },
	{ kind: "disk_full" },
	{ kind: "damaged" },
	{ kind: "working", agents: [{ agent: "agent-hdr", title: "HDR tone mapping" }] },
	{
		kind: "working",
		agents: [
			{ agent: "agent-hdr", title: "HDR tone mapping" },
			{ agent: "agent-gone", title: null },
		],
	},
	...(["merge", "rebase", "cherry_pick", "revert", "conflict"] as const).map(
		(what): RewindFilesStay => ({ kind: "under_way", what })
	),
	{ kind: "branch", then: "usage-cache", now: "main" },
	{ kind: "branch", then: "usage-cache", now: null },
	{ kind: "elsewhere", folder: "/Users/me/code/example-app" },
	{ kind: "failed", reason: "git took too long" },
];

/** Every reason one file can stay for, to try the words for each. */
export const REWIND_LEFT: readonly RewindLeftWhy[] = [
	{ kind: "changed" },
	{ kind: "blocked" },
	{ kind: "repository" },
	{ kind: "linked" },
	{ kind: "no_room" },
	{ kind: "denied" },
	{ kind: "damaged" },
	{ kind: "working" },
	{ kind: "kept", name: ".maxhq-3f9a1c0b7d2e-91ab54c0d3f7.new" },
	{ kind: "failed", reason: "Input/output error" },
];

type Seed = readonly [path: string, change: RewindChange, by: RewindBy, edited: boolean];

const TURNS: RewindBy = { who: "turns" };

/** The files of the agent's own turns that no edit names. */
const BY_COMMANDS: readonly Seed[] = [
	["Cargo.lock", "change", TURNS, false],
	["docs/old-meter.md", "make", TURNS, false],
	["src/generated/limits.rs", "remove", TURNS, false],
];

/** The files that stay at first, one for each reason. */
const ASKED: readonly Seed[] = [
	["README.md", "change", { who: "since" }, true],
	["docs/limits.md", "remove", { who: "since" }, false],
	[
		"src/poll.rs",
		"change",
		{ who: "others", agents: [{ agent: "agent-open-file", title: "Show the release plan" }] },
		true,
	],
	[
		"src/shared/clock.rs",
		"change",
		{ who: "others", agents: [{ agent: "agent-gone", title: null }] },
		false,
	],
	["tests/meter.rs", "make", { who: "unknown" }, false],
];

const UNSAVED: readonly (readonly [string, RewindUnsavedWhy])[] = [
	[".env.local", "secret"],
	["assets/demo.mov", "too_large"],
	["dist/meter.js", "ignored"],
	["vendor/charts/index.js", "repository"],
];

const listOf = (seeds: readonly Seed[], first: number, count = seeds.length): RewindFileList => ({
	count,
	files: seeds.slice(0, NAMED).map(([path, change, by, edited], i): RewindFile => ({
		id: first + i,
		path,
		change,
		by,
		edited,
	})),
});

/** The files in its checkout that the agent edited in `gone`, each once. */
const editsOf = (gone: readonly TimelineItem[]): Seed[] => {
	const ops = new Map<string, RewindChange>();
	for (const item of gone) {
		if (item.kind !== "file_change" || item.status !== "completed") continue;
		for (const { path, op } of item.changes) {
			if (path.startsWith("/") || ops.has(path)) continue;
			ops.set(path, op === "add" ? "remove" : op === "delete" ? "make" : "change");
		}
	}
	const asked = new Set(ASKED.map(([path]) => path));
	return [...ops]
		.filter(([path]) => !asked.has(path))
		.map(([path, change]): Seed => [path, change, TURNS, true]);
};

const inOrder = (seeds: readonly Seed[]): Seed[] =>
	[...seeds].sort(([one], [two]) => (one < two ? -1 : one > two ? 1 : 0));

/** What going back does to the files of `agent`, whose items in `gone` go. */
export const mockRewindFiles = (
	agent: Agent,
	gone: readonly TimelineItem[],
	entity: (key: string) => Entity | undefined
): RewindFiles => {
	const workspace = entity(`workspace:${agent.workspace}`);
	if (workspace?.entity === "workspace" && workspace.location.type === "container") {
		return { kind: "stay", why: { kind: "container" } };
	}
	const why = STAYS[agent.id];
	if (why) return { kind: "stay", why };
	const list = `list-${agent.id}`;
	if (agent.id === SAME_FILES_AGENT) {
		const none = { count: 0, files: [] };
		return { kind: "changed", list, back: none, ask: none, unsaved: none };
	}
	const many = Array.from({ length: agent.id === MANY_FILES_AGENT ? 1_240 : 0 }, (_, i): Seed => [
		`src/icons/${String(i).padStart(4, "0")}.svg`,
		i % 3 === 0 ? "remove" : "change",
		TURNS,
		false,
	]);
	const back = inOrder([...editsOf(gone), ...BY_COMMANDS, ...many]);
	return {
		kind: "changed",
		list,
		back: listOf(back, 0),
		ask: listOf(ASKED, back.length),
		unsaved: {
			count: UNSAVED.length,
			files: UNSAVED.map(([path, reason]) => ({ path, why: reason })),
		},
	};
};

/** The edits that stay, without the files that go back at first. */
export const mockEditsLeft = (stays: RewindStays, files: RewindFiles): RewindStays => {
	if (files.kind === "stay") return stays;
	const back = new Set(files.back.files.map(({ path }) => path));
	const items = stays.files.items.filter(({ text }) => !back.has(text));
	return { ...stays, files: { count: items.length, items } };
};

const NONE = { count: 0, files: [] };

/** What came of the files you picked. */
export type MockRewound = {
	readonly files: RewoundFiles;
	/** How many of the agent's edits stay all the same. */
	readonly edits: number;
	/** The first file that went back. */
	readonly first: string | undefined;
};

/** What becomes of the files you picked. */
export const mockRewound = (agent: AgentId, files: RewindFiles, pick: RewindPick): MockRewound => {
	if (files.kind === "stay" || files.list !== pick.list) {
		throw new Error("The list of files is too old. Open it again and pick from the new one.");
	}
	const { back, ask } = files;
	const also = new Set(pick.also ?? []);
	const except = new Set(pick.except ?? []);
	const went = back.files.filter(({ id }) => also.has(id) || (pick.back && !except.has(id)));
	const unnamed = pick.back ? back.count - back.files.length : 0;
	const left = ask.files.filter(({ id }) => also.has(id));
	const all = went.length + unnamed;
	const halfway = agent === CUT_SHORT_AGENT && all > 1 ? Math.floor(all / 2) : 0;
	const edited = [...back.files, ...ask.files].filter((file) => file.edited).length;
	return {
		files: {
			state: halfway > 0 ? "cut_short" : "done",
			put: all - halfway,
			waiting: halfway,
			left: {
				count: left.length,
				files: left.map(({ path }) => ({ path, why: { kind: "changed" } })),
			},
		},
		edits: edited - went.filter((file) => file.edited).length,
		first: went[0]?.path,
	};
};

/** The files once you carry on with what was cut short. */
export const mockFinished = (files: RewoundFiles): RewoundFiles => {
	if (files.state !== "cut_short") {
		throw new Error("There's nothing to carry on with. The files aren't waiting.");
	}
	return { ...files, state: "done", put: files.put + files.waiting, waiting: 0 };
};

/** What becomes of the files as going back is undone: one has changed since. */
export const mockUndone = (files: RewoundFiles, path: string | undefined): RewoundFiles => {
	const all = files.put + files.waiting;
	if (all < 2 || path === undefined) return { state: "done", put: all, waiting: 0, left: NONE };
	return {
		state: "done",
		put: all - 1,
		waiting: 0,
		left: { count: 1, files: [{ path, why: { kind: "changed" } }] },
	};
};
