// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The keyboard shortcuts the list shows, in groups. The pane, inbox and
// find shortcuts come from `SHORTCUTS` with the keys they have now, so one
// added there shows up without a change here, under Other until it gets
// words. The keys that other parts of the app listen for, such as the
// composer's, are written out here, and those keep their key. Enter and Cmd+Enter read as this Mac's pick for a working agent,
// and the raw text keys as they're set in Settings, with what they do.

import { type BusySend, DEFAULT_BUSY_SEND } from "@maxhq/shared/composer/send";
import { t } from "@maxhq/shared/i18n";

import {
	keyHint,
	type KeyName,
	type Mods,
	plainHint as plain,
	SHORTCUTS,
	type Shortcut,
	type ShortcutId,
	terminalFind,
	terminalPalette,
} from "@/layout/shortcuts";
import { onMac } from "@/native/platform";
import { DEFAULT_FORMS, otherLabel, type UsualForms } from "@/raw-clipboard/forms";
import { chordHint } from "@/keys/chord";
import { DEFAULT_RAW_KEYS, RAW_EDITS, type RawKeys } from "@/raw-clipboard/keys";

/** The groups, in the order the list shows them. */
export const SHORTCUT_GROUPS = [
	"General",
	"Agents",
	"Sidebar",
	"Inbox",
	"Panes",
	"Editor",
	"Changes",
	"Find",
	"Composer",
	"Notes",
	"Other",
] as const;

export type ShortcutGroup = (typeof SHORTCUT_GROUPS)[number];

/** One line of the list. */
export type ShortcutRow = {
	/** What the key does. */
	readonly what: string;
	/** The keys as a menu writes them, such as ⇧⌘D. More than one means any of them. */
	readonly keys: readonly string[];
	readonly group: ShortcutGroup;
	/** Whether the key works only in projects mode, where the panes show. */
	readonly projectsOnly: boolean;
	/** The shortcut whose key you can change, for a line that is one. */
	readonly id?: ShortcutId;
};

// A line of the list: a shortcut from `SHORTCUTS` by its name, or a key
// another part of the app listens for.
type Line = {
	readonly what: string;
	readonly group: ShortcutGroup;
	readonly projectsOnly?: boolean;
} & ({ readonly id: ShortcutId } | { readonly keys: readonly string[] });

const ENTER: KeyName = { mac: "⏎", other: "Enter" };
const UP: KeyName = {
	mac: "↑",
	get other() {
		return t("Up");
	},
};
const DOWN: KeyName = {
	mac: "↓",
	get other() {
		return t("Down");
	},
};
const ESCAPE: KeyName = { mac: "Esc", other: "Esc" };

// Command, or Control off a Mac, with a key that has no letter.
const command = (key: KeyName, mods: Mods = {}): string =>
	keyHint({ label: onMac() ? key.mac : key.other, code: "", ...mods });

// The keys the editor itself takes, the ones people look for most. They stay
// as they are.
const EDITOR_KEYS: readonly {
	readonly what: () => string;
	readonly keys: () => readonly string[];
}[] = [
	{
		what: () => t("Select the next one like it"),
		keys: () => [keyHint({ label: "D", code: "" })],
	},
	{
		what: () => t("Select every one like it"),
		keys: () => [keyHint({ label: "L", code: "", shift: true })],
	},
	{
		what: () => t("Comment the lines out, or in again"),
		keys: () => [keyHint({ label: "/", code: "" })],
	},
	{
		what: () => t("Replace in the file"),
		keys: () => [
			onMac()
				? keyHint({ label: "F", code: "", alt: true })
				: keyHint({ label: "H", code: "" }),
		],
	},
	{
		what: () => t("Move the lines up or down"),
		keys: () => [plain(UP, { alt: true }), plain(DOWN, { alt: true })],
	},
	{
		what: () => t("Add a cursor above or below"),
		keys: () => [command(UP, { alt: true }), command(DOWN, { alt: true })],
	},
	{
		what: () => t("Go to a line"),
		keys: () => [plain("G", { control: true })],
	},
	{
		what: () => t("Have Tab move on instead of indenting, or indent again"),
		keys: () => [
			onMac() ? plain("M", { control: true, shift: true }) : plain("M", { control: true }),
		],
	},
];

const ATTACH: Shortcut = { label: "U", code: "KeyU" };

// The list in order. The projects-only shortcuts are the ones `commandFor`
// checks after the mode, and the panes' arrows and numbers. The raw text
// keys are the ones set in Settings.
const lines = (pick: BusySend, raw: RawKeys, forms: UsualForms): readonly Line[] => [
	{ what: t("Open the command palette"), group: "General", id: "palette" },
	{
		what: t("Open the command palette, from a terminal"),
		group: "General",
		// A Mac uses the line above's key, so the line shows only elsewhere.
		keys: onMac() ? [] : [keyHint(terminalPalette())],
	},
	{ what: t("Show keyboard shortcuts"), group: "General", id: "shortcuts" },
	{ what: t("Open settings"), group: "General", id: "settings" },
	...RAW_EDITS.map((edit): Line => ({
		what: otherLabel(edit, forms),
		group: "General",
		keys: [chordHint(raw[edit])],
	})),
	{ what: t("Make the interface larger"), group: "General", id: "larger" },
	{ what: t("Make the interface smaller"), group: "General", id: "smaller" },
	{ what: t("Put the interface back to its usual size"), group: "General", id: "actualSize" },
	{
		what: t("Go to the header, the sidebar or the main area, or back with Shift"),
		group: "General",
		keys: [plain("F6")],
	},
	{ what: t("New agent"), group: "Agents", id: "newAgent" },
	{
		what: t("Go through the agents you opened last while you hold it, or back with Shift"),
		group: "Agents",
		id: "recent",
	},
	{ what: t("Open the next agent waiting on you"), group: "Agents", id: "nextWaiting" },
	{ what: t("Start the agent, in the New agent form"), group: "Agents", keys: [command(ENTER)] },
	{
		what: t("Send the picked answer, on a card that waits on you"),
		group: "Agents",
		keys: [plain(ENTER)],
	},
	{
		what: t("Pick that answer, on a card that waits on you"),
		group: "Agents",
		keys: [plain({ mac: "1–9", other: "1–9" })],
	},
	{ what: t("Show or hide the sidebar"), group: "Sidebar", id: "sidebar" },
	{ what: t("Filter the agents"), group: "Sidebar", id: "filter" },
	{ what: t("Open the first agent the filter shows"), group: "Sidebar", keys: [plain(ENTER)] },
	{ what: t("Clear the filter, then leave it"), group: "Sidebar", keys: [plain(ESCAPE)] },
	{
		what: t("Resize the sidebar, on its edge with focus"),
		group: "Sidebar",
		keys: [plain({ mac: "←→", other: t("Left/Right") })],
	},
	{
		what: t("Move between the agents, on an agent with focus"),
		group: "Sidebar",
		keys: [plain({ mac: "↑↓", other: t("Up/Down") })],
	},
	{ what: t("Open the agent, on an agent with focus"), group: "Sidebar", keys: [plain(ENTER)] },
	{
		what: t("Settle and go to the next agent waiting, or settle the picked ones"),
		group: "Inbox",
		id: "settle",
	},
	{ what: t("Pin or unpin the chosen agents"), group: "Inbox", id: "pin" },
	{ what: t("Undo the last change, while its notice shows"), group: "Inbox", id: "undo" },
	{
		what: t("Move to the pane on that side"),
		group: "Panes",
		projectsOnly: true,
		keys: [keyHint({ label: onMac() ? "←→↑↓" : "Arrows", code: "", alt: true })],
	},
	{ what: t("Next tab"), group: "Panes", projectsOnly: true, id: "nextTab" },
	{ what: t("Previous tab"), group: "Panes", projectsOnly: true, id: "previousTab" },
	{
		what: t("Show the tab at that place, 9 for the last"),
		group: "Panes",
		projectsOnly: true,
		keys: [keyHint({ label: "1–9", code: "" })],
	},
	{ what: t("Split right"), group: "Panes", projectsOnly: true, id: "splitRight" },
	{ what: t("Split down"), group: "Panes", projectsOnly: true, id: "splitDown" },
	{ what: t("Maximize or restore the pane"), group: "Panes", projectsOnly: true, id: "maximize" },
	{ what: t("Close the tab"), group: "Panes", projectsOnly: true, id: "close" },
	{ what: t("Reopen the last closed tab"), group: "Panes", id: "reopen" },
	{ what: t("Show the agent's changes"), group: "Panes", projectsOnly: true, id: "changes" },
	{ what: t("Go to a file"), group: "Panes", projectsOnly: true, id: "goToFile" },
	{ what: t("Search in files"), group: "Panes", projectsOnly: true, id: "searchFiles" },
	{
		what: t("Show or hide the terminal panel"),
		group: "Panes",
		projectsOnly: true,
		id: "terminal",
	},
	{
		what: t("Jump to the previous or next command, in a terminal"),
		group: "Panes",
		projectsOnly: true,
		// Control alone with an arrow goes to the shell off a Mac.
		keys: [command(UP, { shift: !onMac() }), command(DOWN, { shift: !onMac() })],
	},
	{ what: t("Save the file"), group: "Editor", projectsOnly: true, id: "editorSave" },
	{ what: t("Save every file"), group: "Editor", projectsOnly: true, id: "editorSaveAll" },
	{ what: t("Close the file"), group: "Editor", projectsOnly: true, id: "editorClose" },
	{
		what: t("Show or hide the files beside the panes"),
		group: "Editor",
		projectsOnly: true,
		id: "editorColumn",
	},
	{ what: t("Go to the Explorer"), group: "Editor", projectsOnly: true, id: "editorExplorer" },
	{
		what: t("Go to Source control"),
		group: "Editor",
		projectsOnly: true,
		id: "editorChanges",
	},
	{
		what: t("Open the file beside itself"),
		group: "Editor",
		projectsOnly: true,
		id: "editorSplit",
	},
	{
		what: t("Ask an agent about the selected lines"),
		group: "Editor",
		projectsOnly: true,
		id: "editorAsk",
	},
	{ what: t("Back to where you were"), group: "Editor", projectsOnly: true, id: "editorBack" },
	{
		what: t("Forward again"),
		group: "Editor",
		projectsOnly: true,
		id: "editorForward",
	},
	...EDITOR_KEYS.map(({ what, keys }): Line => ({
		what: what(),
		group: "Editor",
		projectsOnly: true,
		keys: keys(),
	})),
	{
		what: t("Go from file to file, on a file's name"),
		group: "Changes",
		projectsOnly: true,
		keys: [plain(UP), plain(DOWN)],
	},
	{
		what: t("Go into the file's lines, on a file's name"),
		group: "Changes",
		projectsOnly: true,
		keys: [plain({ mac: "→", other: t("Right") })],
	},
	{
		what: t("Mark the file as viewed, on a file's name"),
		group: "Changes",
		projectsOnly: true,
		keys: ["V"],
	},
	{
		what: t("Go from line to line, in a file's lines"),
		group: "Changes",
		projectsOnly: true,
		keys: [plain(UP), plain(DOWN), "J", "K"],
	},
	{
		what: t("Pick more lines, in a file's lines"),
		group: "Changes",
		projectsOnly: true,
		keys: [plain(UP, { shift: true }), plain(DOWN, { shift: true })],
	},
	{
		what: t("Comment on the lines, in a file's lines"),
		group: "Changes",
		projectsOnly: true,
		keys: ["C", plain(ENTER)],
	},
	{
		what: t("Back to the file's name, in a file's lines"),
		group: "Changes",
		projectsOnly: true,
		keys: [plain(ESCAPE)],
	},
	{ what: t("Find in the conversation"), group: "Find", projectsOnly: true, id: "find" },
	{
		what: t("Find in the terminal"),
		group: "Find",
		projectsOnly: true,
		// A Mac uses the line above's key, so the line shows only elsewhere.
		keys: onMac() ? [] : [keyHint(terminalFind())],
	},
	{
		what: t("Next or previous match"),
		group: "Find",
		projectsOnly: true,
		keys: [plain(ENTER), plain(ENTER, { shift: true })],
	},
	{ what: t("Close find"), group: "Find", projectsOnly: true, keys: [plain(ESCAPE)] },
	{
		what:
			pick === "steer"
				? t("Send, or steer while the agent works")
				: t("Send, or queue while the agent works"),
		group: "Composer",
		keys: [plain(ENTER)],
	},
	{
		what:
			pick === "steer"
				? t("Queue until the agent finishes")
				: t("Send at once to steer the agent"),
		group: "Composer",
		keys: [command(ENTER)],
	},
	// Only a Mac has speech to text.
	...(onMac()
		? [
				{
					what: t("Dictate, or hold it while you talk"),
					group: "Composer" as const,
					id: "dictate" as const,
				},
			]
		: []),
	{
		what: t("New line"),
		group: "Composer",
		keys: [plain(ENTER, { shift: true }), plain(ENTER, { alt: true })],
	},
	{
		what: t("Edit the last queued message, from an empty composer"),
		group: "Composer",
		keys: [plain(UP)],
	},
	{
		what: t("Bring back an earlier message, with the caret at the start"),
		group: "Composer",
		keys: [plain(UP), plain(DOWN)],
	},
	{ what: t("Stop the agent's turn"), group: "Composer", id: "stop" },
	{ what: t("Attach files"), group: "Composer", keys: [keyHint(ATTACH)] },
	{
		what: t("Move the lines up or down, in a note"),
		group: "Notes",
		keys: [plain(UP, { alt: true }), plain(DOWN, { alt: true })],
	},
	{
		what: t("Copy the lines up or down, in a note"),
		group: "Notes",
		keys: [plain(UP, { alt: true, shift: true }), plain(DOWN, { alt: true, shift: true })],
	},
];

// "nextTab" as "Next tab", for a shortcut with no words yet.
const nameOf = (id: string): string => {
	const spaced = id.replace(/([A-Z])/g, " $1").toLowerCase();
	return spaced.charAt(0).toUpperCase() + spaced.slice(1);
};

// A shortcut's own key, or none once you took it off.
const keyed = (id: ShortcutId) => {
	const hint = keyHint(SHORTCUTS[id]);
	return { id, keys: hint === "" ? [] : [hint] };
};

/**
 * Every shortcut, by group, each group in the order its lines are written.
 * `pick` is what Enter does while an agent works, `raw` the raw text keys
 * set on this computer and `forms` what its usual copy and paste keys do,
 * which the raw text keys do the other way.
 */
export const shortcutRows = (
	pick: BusySend = DEFAULT_BUSY_SEND,
	raw: RawKeys = DEFAULT_RAW_KEYS,
	forms: UsualForms = DEFAULT_FORMS
): readonly ShortcutRow[] => {
	const all = Object.keys(SHORTCUTS) as ShortcutId[];
	const used = new Set<ShortcutId>();
	const rows: ShortcutRow[] = lines(pick, raw, forms).map((line) => {
		const row = { what: line.what, group: line.group, projectsOnly: !!line.projectsOnly };
		if ("keys" in line) return { ...row, keys: line.keys };
		used.add(line.id);
		return { ...row, ...keyed(line.id) };
	});
	for (const id of all) {
		if (!used.has(id))
			rows.push({ what: nameOf(id), group: "Other", projectsOnly: false, ...keyed(id) });
	}
	return SHORTCUT_GROUPS.flatMap((group) =>
		rows.filter((row) => row.group === group && (row.id !== undefined || row.keys.length > 0))
	);
};
