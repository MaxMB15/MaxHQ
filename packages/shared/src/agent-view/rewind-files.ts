// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The files that go back with a conversation, the same on the desktop and
// the phone: which ones you tick, starting with those only the agent's turns
// changed, what that asks maxd for, and the words for each list and reason.
// This is what you read before MaxHQ writes into your project, so a file
// that may hold someone else's work is never ticked unless you tick it, and
// one MaxHQ never saved can't be. Then what came of them: the line in the
// conversation, and the files that stayed, by name.

import { useCallback, useMemo, useState } from "react";

import type {
	RewindAgentName,
	RewindChange,
	RewindFile,
	RewindFiles,
	RewindFilesStay,
	RewindLeftWhy,
	RewindPick,
	RewindUnsavedWhy,
	RewindUnderWay,
	RewoundFiles,
} from "../bindings";
import { t } from "../i18n";
import { FILE_STATUS } from "../pulls/look";
import { listInWords, plural } from "../status/format";

/** The lists maxd gave of the files that aren't as they were before the message. */
export type FileLists = Extract<RewindFiles, { kind: "changed" }>;

/** The files you ticked. */
export type FileTicks = {
	/** The named files that go back, by their number in the lists. */
	readonly ticked: ReadonlySet<number>;
	/** Whether the files the first list counts but has no room to name go back too. */
	readonly rest: boolean;
};

/** How many files the first list counts and doesn't name. */
export const unnamedBack = ({ back }: FileLists): number => back.count - back.files.length;

/** What's ticked at first: every file only the agent's turns changed, and nothing else. */
export const firstTicks = (lists: FileLists): FileTicks => ({
	ticked: new Set(lists.back.files.map(({ id }) => id)),
	rest: true,
});

const NONE: FileTicks = { ticked: new Set(), rest: false };

/** How many files go back. */
export const tickedCount = (lists: FileLists, ticks: FileTicks): number =>
	ticks.ticked.size + (ticks.rest ? unnamedBack(lists) : 0);

/** Whether any file in the lists can go back at all. */
export const canTick = ({ back, ask }: FileLists): boolean => back.count + ask.count > 0;

/** Ticks or unticks one named file. */
export const tickFile = (ticks: FileTicks, id: number, on: boolean): FileTicks => {
	const ticked = new Set(ticks.ticked);
	if (on) ticked.add(id);
	else ticked.delete(id);
	return { ...ticks, ticked };
};

/** Ticks or unticks the files the first list has no room to name. */
export const tickRest = (ticks: FileTicks, on: boolean): FileTicks => ({ ...ticks, rest: on });

/**
 * The tick above the lists: off unticks every file, and on ticks the ones
 * ticked at first again, never those that may hold someone else's work.
 */
export const tickAll = (lists: FileLists, ticks: FileTicks): FileTicks =>
	tickedCount(lists, ticks) > 0 ? NONE : firstTicks(lists);

/** Whether the tick above the lists has anything to do. */
export const hasAllTick = (lists: FileLists, ticks: FileTicks): boolean =>
	lists.back.count > 0 || tickedCount(lists, ticks) > 0;

/** What to ask maxd for. With nothing ticked it still names the lists, so the agent learns which files stayed. */
export const pickOf = (lists: FileLists, ticks: FileTicks): RewindPick => {
	const back = new Set(lists.back.files.map(({ id }) => id));
	const ticked = [...ticks.ticked].sort((a, b) => a - b);
	return ticks.rest
		? {
				list: lists.list,
				back: true,
				except: [...back].filter((id) => !ticks.ticked.has(id)).sort((a, b) => a - b),
				also: ticked.filter((id) => !back.has(id)),
			}
		: { list: lists.list, back: false, except: [], also: ticked };
};

/** The ticks for a plan's lists and what changes them, kept while the dialog shows. */
export const useFileTicks = (lists: FileLists | null) => {
	const [ticks, setTicks] = useState<FileTicks>(() => (lists ? firstTicks(lists) : NONE));
	const count = lists ? tickedCount(lists, ticks) : 0;
	const all = useCallback(() => lists && setTicks((now) => tickAll(lists, now)), [lists]);
	const one = useCallback(
		(id: number, on: boolean) => setTicks((now) => tickFile(now, id, on)),
		[]
	);
	const rest = useCallback((on: boolean) => setTicks((now) => tickRest(now, on)), []);
	const pick = useMemo(() => (lists ? pickOf(lists, ticks) : undefined), [lists, ticks]);
	return { ticks, count, pick, all, one, rest };
};

// Agents by their titles, with one that's gone as such.
const namesOf = (agents: readonly RewindAgentName[]): string =>
	listInWords(agents.map(({ title }) => title ?? t("an agent that's gone")));

const UNDER_WAY: Record<RewindUnderWay, () => string> = {
	merge: () => t("A merge is under way in the checkout."),
	rebase: () => t("A rebase is under way in the checkout."),
	cherry_pick: () => t("A cherry-pick is under way in the checkout."),
	revert: () => t("A revert is under way in the checkout."),
	conflict: () => t("Files in the checkout are in conflict."),
};

/** Why none of the files can go back, in a sentence. `device` is where the agent works. */
export const filesStayWhy = (why: RewindFilesStay, device: string): string => {
	switch (why.kind) {
		case "container":
			return t("MaxHQ doesn't save the files of agents in containers yet.");
		case "no_checkout":
			return t(
				"The agent's folder isn't in a git checkout, so MaxHQ saves none of its files."
			);
		case "off":
			return t("Save files around each turn is off on {{device}}.", { device });
		case "needs_yes":
			return t(
				"MaxHQ saves them once you agree to the repository's own git settings, which showing the agent's changes asks for."
			);
		case "no_save":
			return t("MaxHQ has no copy of them from just before this message.");
		case "saving":
			return t("MaxHQ is still saving them. Try again once it's done.");
		case "too_many":
			return why.files === null
				? t("The checkout has more files than {{device}} saves.", { device })
				: t("The checkout has {{files}}, more than {{device}} saves.", {
						files: plural(why.files, "file"),
						device,
					});
		case "no_room":
			return t("They take more room than {{device}} keeps for saved files.", { device });
		case "disk_full":
			return t("The disk on {{device}} is almost full.", { device });
		case "damaged":
			return t("Part of what MaxHQ saved of them is missing or was changed.");
		case "working":
			return t("{{names}} works in the same checkout. The files can go back once it stops.", {
				count: why.agents.length,
				names: namesOf(why.agents),
			});
		case "under_way":
			return UNDER_WAY[why.what]();
		case "branch":
			return t("The checkout was on {{then}} then, and is on {{now}} now.", {
				then: why.then ?? t("no branch"),
				now: why.now ?? t("no branch"),
			});
		case "elsewhere":
			return t(
				"The agent works in another checkout now than {{folder}}, where it was then.",
				{
					folder: why.folder,
				}
			);
		case "failed":
			return t("MaxHQ couldn't look at them: {{reason}}", { reason: why.reason });
	}
};

/**
 * What the dialog says of the files when there's nothing to tick, or null
 * when there is. None is a maxd too old to put any back.
 */
export const filesLine = (files: RewindFiles | null | undefined, device: string): string | null => {
	const stay = t("The files stay as they are.");
	if (!files)
		return `${stay} ${t("Update maxd on {{device}} to put them back too.", { device })}`;
	if (files.kind === "stay") return `${stay} ${filesStayWhy(files.why, device)}`;
	if (canTick(files)) return null;
	if (files.unsaved.count > 0)
		return `${stay} ${t("{{count, number}} file MaxHQ never saved stays as it is.", {
			count: files.unsaved.count,
		})}`;
	return t("The files are as they were before this message.");
};

/** The tick above the lists: how many go back with it on. */
export const putBackLabel = (lists: FileLists, ticks: FileTicks): string => {
	const count = tickedCount(lists, ticks);
	return t("Put {{count, number}} file back", {
		count: count > 0 ? count : tickedCount(lists, firstTicks(lists)),
	});
};

/** What happens to the files with these ticks, a sentence each, under the tick. */
export const filesSummary = (lists: FileLists, ticks: FileTicks): string[] => {
	const count = tickedCount(lists, ticks);
	const asked = lists.ask.files.filter(({ id }) => !ticks.ticked.has(id)).length;
	const askLeft = asked + (lists.ask.count - lists.ask.files.length);
	if (count === 0) {
		return [
			t("The files stay as they are."),
			...(lists.back.count === 0 && askLeft > 0
				? [
						t(
							"{{count, number}} file that may hold someone else's work goes back only if you tick it.",
							{ count: askLeft }
						),
					]
				: []),
		];
	}
	const backLeft =
		lists.back.files.filter(({ id }) => !ticks.ticked.has(id)).length +
		(ticks.rest ? 0 : unnamedBack(lists));
	return [
		t(
			"MaxHQ first saves the files as they are now, so Undo brings them back too. A file someone changes at the last moment stays as it is, and MaxHQ names it."
		),
		...(askLeft > 0
			? [
					t("{{count, number}} file that may hold someone else's work stays as it is.", {
						count: askLeft,
					}),
				]
			: []),
		...(backLeft > 0
			? [t("{{count, number}} file you unticked stays as it is.", { count: backLeft })]
			: []),
		...(lists.unsaved.count > 0
			? [
					t("{{count, number}} file MaxHQ never saved stays as it is.", {
						count: lists.unsaved.count,
					}),
				]
			: []),
	];
};

/** What going back does to a file, in the Changes pane's words. */
export const changeWord = (change: RewindChange): string =>
	FILE_STATUS[change === "make" ? "added" : change === "remove" ? "removed" : "modified"];

/** Why a file is in its list, or null when only the agent's own edits changed it. */
export const fileWhy = ({ by, edited }: RewindFile): string | null => {
	const why = [
		...(by.who === "since" ? [t("changed since")] : []),
		...(by.who === "others"
			? [
					t("changed while {{names}} worked here too", {
						count: by.agents.length,
						names: namesOf(by.agents),
					}),
				]
			: []),
		...(by.who === "unknown" ? [t("can't tell whose")] : []),
		...(edited ? [] : [t("by a command, or by you")]),
	];
	return why.length > 0 ? why.join(" · ") : null;
};

const UNSAVED: Record<RewindUnsavedWhy, () => string> = {
	secret: () => t("looks like a secret"),
	too_large: () => t("too large to save"),
	repository: () => t("in another repository"),
	ignored: () => t("git ignores it"),
	unreadable: () => t("couldn't be read"),
	changing: () => t("kept changing as it was read"),
};

/** Why a file was never saved. */
export const unsavedWhy = (why: RewindUnsavedWhy): string => UNSAVED[why]();

/** One file in a list the dialog opens. */
export type FileRow = {
	/** Its number in the lists, or null for one that can't be ticked. */
	readonly id: number | null;
	readonly path: string;
	/** What going back does to it, or null for one that stays whatever you say. */
	readonly change: string | null;
	readonly removes: boolean;
	readonly why: string | null;
	readonly ticked: boolean;
};

/** The line under a list that's cut short. `tick` is set when the ones it counts can be ticked. */
export type MoreRow = {
	readonly text: string;
	readonly tick: boolean | null;
	readonly count: number;
};

/** One of the lists the dialog opens. */
export type FileSection = {
	readonly key: "back" | "ask" | "unsaved";
	readonly title: string;
	readonly rows: readonly FileRow[];
	readonly more: MoreRow | null;
};

const fileRow = (file: RewindFile, ticks: FileTicks): FileRow => ({
	id: file.id,
	path: file.path,
	change: changeWord(file.change),
	removes: file.change === "remove",
	why: fileWhy(file),
	ticked: ticks.ticked.has(file.id),
});

/** The lists the dialog opens: the files that go back at first, those that stay, and those never saved. */
export const fileSections = (lists: FileLists, ticks: FileTicks): FileSection[] => {
	const { back, ask, unsaved } = lists;
	const unnamed = unnamedBack(lists);
	const askMore = ask.count - ask.files.length;
	const unsavedMore = unsaved.count - unsaved.files.length;
	const sections: FileSection[] = [
		{
			key: "back",
			title: t("Only this agent changed these"),
			rows: back.files.map((file) => fileRow(file, ticks)),
			more:
				unnamed > 0
					? {
							text: t("And {{count, number}} more", { count: unnamed }),
							tick: ticks.rest,
							count: unnamed,
						}
					: null,
		},
		{
			key: "ask",
			title: t("Someone else may have changed these"),
			rows: ask.files.map((file) => fileRow(file, ticks)),
			more:
				askMore > 0
					? {
							text: t("And {{count, number}} more, which stay as they are", {
								count: askMore,
							}),
							tick: null,
							count: askMore,
						}
					: null,
		},
		{
			key: "unsaved",
			title: t("MaxHQ never saved these"),
			rows: unsaved.files.map(({ path, why }): FileRow => ({
				id: null,
				path,
				change: null,
				removes: false,
				why: unsavedWhy(why),
				ticked: false,
			})),
			more:
				unsavedMore > 0
					? {
							text: t("And {{count, number}} more", { count: unsavedMore }),
							tick: null,
							count: unsavedMore,
						}
					: null,
		},
	];
	return sections.filter((section) => section.rows.length > 0 || section.more !== null);
};

/** The words of the files' part of the dialog that are the same for every plan. */
export const FILES_WORDS = {
	get show() {
		return t("Show files");
	},
	get hide() {
		return t("Hide files");
	},
	/** What a file's tick says to a screen reader. */
	tick(path: string) {
		return t("Put {{path}} back", { path });
	},
	/** What the tick for the files a list can't name says to a screen reader. */
	rest(count: number) {
		return t("Put {{count, number}} more back", { count });
	},
	get finish() {
		return t("Finish");
	},
	get ok() {
		return t("OK");
	},
};

/** How the files of the line where an agent went back stand, in a sentence or two. */
export const rewoundNote = (files: RewoundFiles | null): string => {
	if (files === null) return t("The files stayed as they were.");
	const { state, put, waiting, left } = files;
	if (state === "writing")
		return t("Putting {{count, number}} file back.", { count: put + waiting });
	if (state === "cut_short")
		return t("MaxHQ stopped before the files were all back. {{count, number}} still waits.", {
			count: waiting,
		});
	if (put === 0 && left.count === 0) return t("The files stayed as they were.");
	return [
		...(put > 0 ? [t("{{count, number}} file went back.", { count: put })] : []),
		...(left.count > 0
			? [t("{{count, number}} file stayed as it was.", { count: left.count })]
			: []),
	].join(" ");
};

/** Whether the line offers to carry on with files that maxd stopped halfway. */
export const canFinish = (files: RewoundFiles | null | undefined, undo: boolean): boolean =>
	undo && files?.state === "cut_short";

/** What you did that the answer is about. */
export type RewoundHow = "back" | "undo" | "finish";

/** Why a file stayed as it was. Undoing names a changed one as changed since you went back. */
export const leftWhy = (why: RewindLeftWhy, how: RewoundHow): string => {
	switch (why.kind) {
		case "changed":
			return how === "undo"
				? t("changed since you went back")
				: t("changed at the last moment");
		case "blocked":
			return t("something is in its way");
		case "repository":
			return t("in another repository now");
		case "linked":
			return t("has a second name, a hard link");
		case "no_room":
			return t("the disk is full");
		case "denied":
			return t("the disk wouldn't let it be written");
		case "damaged":
			return t("what was saved of it is missing or changed");
		case "working":
			return t("another agent started to work here");
		case "kept":
			return t(
				"written twice at the last moment, so its first version is beside it as {{name}}",
				{
					name: why.name,
				}
			);
		case "failed":
			return why.reason;
	}
};

/** Whether what came of the files needs saying: some stayed, or maxd stopped halfway. */
export const worthTelling = (files: RewoundFiles): boolean =>
	files.left.count > 0 || files.state === "cut_short";

/** What the answer says when some files stayed: a title, what went, and each that stayed. */
export const toldWords = (how: RewoundHow, files: RewoundFiles) => {
	const { put, left } = files;
	const went =
		how === "undo"
			? put > 0
				? t("The conversation is back, and {{count, number}} file with it.", { count: put })
				: t("The conversation is back.")
			: how === "finish"
				? t("{{count, number}} file went back.", { count: put })
				: put > 0
					? t("The conversation went back, and {{count, number}} file with it.", {
							count: put,
						})
					: t(
							"The conversation went back, and the files you picked stayed as they were."
						);
	const more = left.count - left.files.length;
	return {
		title:
			left.count > 0
				? t("Some files stayed as they were")
				: t("Not all the files are back yet"),
		went,
		cut:
			files.state === "cut_short"
				? t(
						"MaxHQ stopped before the rest went back. Finish or undo that on the line in the conversation."
					)
				: null,
		heading: left.count > 0 ? t("These stayed as they were:") : null,
		rows: left.files.map(({ path, why }) => ({ path, why: leftWhy(why, how) })),
		more: more > 0 ? t("And {{count, number}} more", { count: more }) : null,
	};
};
