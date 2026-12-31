// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The pane, sidebar, inbox, find and terminal shortcuts and how buttons and
// menus show them. They hold Command on a Mac and Control elsewhere, but the
// terminal drawer's holds Control everywhere, as in other apps' terminals.
// None is a key the composer
// edits text with or one the macOS menu bar takes, which is why closing a
// pane is Shift+W and not W, and maximizing is Shift+M and not M. Undo is
// the one exception: it undoes an inbox change only while its notice shows
// and no text field has focus, so the composer keeps its own undo.
//
// Off a Mac, a terminal and a card holding your keys keep Control and a
// letter for the program, as terminals do, so Control-D still ends input
// and Control-R still searches. The shortcuts reach past them with Shift
// added, the way a terminal passes on Control and Shift.
//
// `SHORTCUTS` holds the keys in use: the defaults below, or your own from
// keys/bindings.ts. Everything that shows or hears a key reads it there, so
// a key you change is right everywhere at once.

import { openNextWaiting } from "@/app/open-agent";
import type { Services } from "@/app/services";
import { bindings, isYourKey } from "@/keys/bindings";
import { type Chord, chordHint, keyLabel, pressMatches } from "@/keys/chord";
import { onMac } from "@/native/platform";
import { finderFor, inTerminal } from "@/agent-view/find/registry";
import { focusActivePane } from "@/agent-view/pane-focus";
import { showColumn } from "@/editor/column-store";
import { editorCommandFor, inEditor } from "@/editor/keys";
import { togglePalette } from "@/palette/store";
import { commandForKey } from "@/project-commands/actions";
import { toggleShortcutList } from "@/shortcut-list/store";
import { canUndoInbox, settleAndMoveOn, togglePinChosen, undoInbox } from "@/sidebar/commands";
import { openChosenChanges } from "@/changes/open";
import { focusFilter } from "@/sidebar/filter";
import { toggleSidebar } from "@/sidebar/toggle";
import { toggleDrawer } from "@/terminal/actions";
import { goToFileHere } from "@/viewer/go-to-file-store";

import {
	closePane,
	cycleTab,
	type FocusDirection,
	focusGroup,
	showTab,
	toggleMaximized,
} from "./commands";
import { panesOf } from "./panes";
import { goToPart } from "./parts";
import { splitPane } from "./split";

/** A key with Command, or Control off a Mac. */
export type Shortcut = {
	/** The key as a menu shows it. */
	readonly label: string;
	/** The key's `KeyboardEvent.code`. */
	readonly code: string;
	readonly shift?: boolean;
	readonly alt?: boolean;
	/** Whether it holds Control on a Mac too, in place of Command. */
	readonly control?: boolean;
	/** The character it goes by, wherever the layout has it, in place of `code`. */
	readonly types?: string;
	/** The key you gave it, which goes before all of the above. */
	readonly chord?: Chord;
};

const ARROWS: Record<FocusDirection, Shortcut> = {
	left: { label: "←", code: "ArrowLeft", alt: true },
	right: { label: "→", code: "ArrowRight", alt: true },
	up: { label: "↑", code: "ArrowUp", alt: true },
	down: { label: "↓", code: "ArrowDown", alt: true },
};

/** The key each shortcut comes with, but for the numbered tabs and the panes' arrows. */
export const DEFAULT_SHORTCUTS = {
	palette: { label: "K", code: "KeyK" },
	nextTab: { label: "]", code: "BracketRight", shift: true },
	previousTab: { label: "[", code: "BracketLeft", shift: true },
	splitRight: { label: "D", code: "KeyD" },
	splitDown: { label: "D", code: "KeyD", shift: true },
	maximize: { label: "M", code: "KeyM", shift: true },
	close: { label: "W", code: "KeyW", shift: true },
	reopen: { label: "T", code: "KeyT", shift: true },
	nextWaiting: { label: "J", code: "KeyJ" },
	settle: { label: "S", code: "KeyS", shift: true },
	pin: { label: "P", code: "KeyP", shift: true },
	undo: { label: "Z", code: "KeyZ" },
	find: { label: "F", code: "KeyF" },
	sidebar: { label: "B", code: "KeyB" },
	filter: { label: "F", code: "KeyF", alt: true },
	// Shown only here: the new-agent form and the gear listen for their own keys.
	newAgent: { label: "N", code: "KeyN" },
	settings: { label: ",", code: "Comma", types: "," },
	stop: { label: ".", code: "Period" },
	shortcuts: { label: "/", code: "Slash" },
	terminal: { label: "`", code: "Backquote", control: true },
	changes: { label: "E", code: "KeyE", shift: true },
	// Held to talk, it needs the release too, so dictation listens for its own.
	dictate: { label: "L", code: "KeyL", shift: true },
	// The size and the agents you opened last work over a dialog or a held
	// key too, so each listens for its own.
	larger: { label: "+", code: "Equal" },
	smaller: { label: "-", code: "Minus", types: "-" },
	actualSize: { label: "0", code: "Digit0" },
	recent: { label: "Tab", code: "Tab", control: true },
	goToFile: { label: "P", code: "KeyP" },
	searchFiles: { label: "F", code: "KeyF", shift: true },
	// Heard only in a file you have open and in the column beside it, where
	// they come before the ones above, see editor/keys.ts.
	editorSave: { label: "S", code: "KeyS" },
	editorSaveAll: { label: "S", code: "KeyS", alt: true },
	editorClose: { label: "W", code: "KeyW" },
	editorColumn: { label: "B", code: "KeyB" },
	editorExplorer: { label: "E", code: "KeyE", shift: true },
	editorChanges: { label: "G", code: "KeyG", control: true, shift: true },
	editorSplit: { label: "\\", code: "Backslash" },
	editorAsk: { label: "I", code: "KeyI" },
	editorBack: { label: "-", code: "Minus", control: true },
	editorForward: { label: "-", code: "Minus", control: true, shift: true },
} as const satisfies Record<string, Shortcut>;

/** A shortcut's name. */
export type ShortcutId = keyof typeof DEFAULT_SHORTCUTS;

/** What a shortcut you took the key off shows and hears: nothing. */
const NO_KEY: Shortcut = { label: "", code: "" };

const inUse = (id: ShortcutId): Shortcut => {
	const yours = bindings()[id];
	if (yours === undefined) return DEFAULT_SHORTCUTS[id];
	return yours === null
		? NO_KEY
		: { label: keyLabel(yours.code) ?? yours.code, code: yours.code, chord: yours };
};

/** Every pane, sidebar, inbox and find shortcut with the key it has now. */
export const SHORTCUTS = Object.defineProperties(
	{},
	Object.fromEntries(
		Object.keys(DEFAULT_SHORTCUTS).map((id) => [
			id,
			{ enumerable: true, get: () => inUse(id as ShortcutId) },
		])
	)
) as { readonly [Id in ShortcutId]: Shortcut };

// A shortcut where a program keeps Control and a letter: the same key on a
// Mac, and with Shift too elsewhere.
// One of your own is as you made it.
const pastProgram = (s: Shortcut): Shortcut => (s.chord ? s : { ...s, shift: !onMac() });

/**
 * Find in a terminal: the same key on a Mac, and with Shift too elsewhere,
 * where a terminal keeps Control and F for its shell and passes on only the
 * keys with Control and Shift.
 */
export const terminalFind = (): Shortcut => pastProgram(SHORTCUTS.find);

/**
 * The command palette from a terminal. Off a Mac, Control and K cuts to the
 * line's end in a shell, so the palette takes Shift there too. On a Mac the
 * terminal has no use for Command and K.
 */
export const terminalPalette = (): Shortcut => pastProgram(SHORTCUTS.palette);

/** How a tooltip or menu writes a shortcut, such as ⇧⌘D on a Mac or Ctrl+Shift+D elsewhere, or nothing without a key. */
export const keyHint = (s: Shortcut): string =>
	s.chord
		? chordHint(s.chord)
		: s.label === ""
			? ""
			: onMac()
				? `${s.alt ? "⌥" : ""}${s.shift ? "⇧" : ""}${s.control ? "⌃" : "⌘"}${s.label}`
				: `Ctrl+${s.alt ? "Alt+" : ""}${s.shift ? "Shift+" : ""}${s.label}`;

/** A key as a Mac writes it and as other systems do, such as ⏎ and Enter. */
export type KeyName = { readonly mac: string; readonly other: string };

/** What a key without Command holds. */
export type Mods = { readonly control?: boolean; readonly alt?: boolean; readonly shift?: boolean };

/**
 * How a hint writes a key that holds no Command, such as ⌥↩ or ⌃C on a Mac
 * and Alt+Enter or Ctrl+C elsewhere. A string is the same on every system.
 */
export const plainHint = (key: KeyName | string, mods: Mods = {}): string => {
	const name = typeof key === "string" ? key : onMac() ? key.mac : key.other;
	return onMac()
		? `${mods.control ? "⌃" : ""}${mods.alt ? "⌥" : ""}${mods.shift ? "⇧" : ""}${name}`
		: `${mods.control ? "Ctrl+" : ""}${mods.alt ? "Alt+" : ""}${mods.shift ? "Shift+" : ""}${name}`;
};

/** A key held with the usual names, as `aria-keyshortcuts` writes them. */
const ariaChord = ({ control, meta, alt, shift }: Chord, label: string): string =>
	[control && "Control", meta && "Meta", alt && "Alt", shift && "Shift", label]
		.filter(Boolean)
		.join("+");

/** A shortcut in the form `aria-keyshortcuts` takes, or nothing without a key. */
export const ariaKeys = (s: Shortcut): string | undefined => {
	if (s.label === "") return undefined;
	if (s.chord) return ariaChord(s.chord, s.label);
	return `${onMac() && !s.control ? "Meta" : "Control"}+${s.alt ? "Alt+" : ""}${s.shift ? "Shift+" : ""}${s.label}`;
};

/**
 * Whether a key or click holds Command alone on a Mac, where Control moves
 * the cursor in the composer and Control-click opens a menu, or Control
 * alone elsewhere.
 */
export const holdsCommand = (e: {
	readonly metaKey: boolean;
	readonly ctrlKey: boolean;
}): boolean => (onMac() ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey);

/** What a shortcut reads from a key press. */
export type Press = Pick<
	KeyboardEvent,
	"key" | "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "repeat"
>;

// Letters go by the letter they type, so Command and D means the key marked
// D on any Latin layout. A layout that types no Latin letter goes by where
// the key sits, and so do the other keys.
/** Whether a key press is the shortcut. A key you gave to one shortcut is no other's. */
export const matches = (e: Omit<Press, "repeat">, s: Shortcut): boolean => {
	if (s.chord) return pressMatches(e, s.chord);
	if (s.label === "" || isYourKey(e)) return false;
	const held = s.control ? e.ctrlKey && !e.metaKey : holdsCommand(e);
	if (!held || !!s.shift !== e.shiftKey || !!s.alt !== e.altKey) return false;
	const typed = e.key.toLowerCase();
	if (s.types !== undefined) return typed === s.types;
	if (s.code.startsWith("Key") && /^[a-z]$/.test(typed)) {
		return typed === s.code.slice(3).toLowerCase();
	}
	return e.code === s.code;
};

// Command and a digit from 1 to 9, which shows that tab.
const tabPlace = (e: Press): number | null => {
	if (!holdsCommand(e) || e.shiftKey || e.altKey || isYourKey(e)) return null;
	const match = /^Digit([1-9])$/.exec(e.code);
	return match ? Number(match[1]) : null;
};

// Whether focus is in a field you type in, which keeps its own undo.
const typing = (): boolean => {
	const at = document.activeElement;
	if (!(at instanceof HTMLElement)) return false;
	return at.isContentEditable || at.matches("input, textarea, select");
};

/** Whether focus is where Control and a letter go to a program: a terminal or a card holding your keys. */
export const keepsControl = (at: Element | null): boolean =>
	inTerminal(at) || !!at?.closest('[data-keys="held"]');

// What a key press does, or null when it isn't a shortcut. Holding a key
// down moves focus or tabs on, and does the rest only once. A command that
// returns true hands your keys to the pane it showed.
const commandFor = (services: Services, e: Press): (() => boolean) | null => {
	const panes = panesOf(services);
	const once = (run: () => boolean) => (e.repeat ? () => false : run);
	// Runs without moving focus.
	const stay = (run: () => void) => () => {
		run();
		return false;
	};
	const held = keepsControl(document.activeElement);
	if (inEditor(document.activeElement)) {
		const command = editorCommandFor(services, e);
		if (command) return once(stay(command));
	}
	if (matches(e, held ? terminalPalette() : SHORTCUTS.palette)) {
		return once(stay(() => togglePalette(services)));
	}
	// F6 is the program's in a terminal.
	if (e.key === "F6" && !held && !e.metaKey && !e.ctrlKey && !e.altKey) {
		return stay(() => goToPart(services, e.shiftKey ? -1 : 1));
	}
	if (matches(e, SHORTCUTS.shortcuts)) return once(stay(() => toggleShortcutList(services)));
	if (matches(e, SHORTCUTS.nextWaiting)) return once(() => openNextWaiting(services));
	if (matches(e, SHORTCUTS.reopen)) return once(panes.reopen);
	// The sidebar's keys work in either mode, and the filter's shows the projects.
	if (matches(e, SHORTCUTS.sidebar)) return once(stay(() => toggleSidebar(services)));
	if (matches(e, SHORTCUTS.filter)) return once(stay(() => focusFilter(services)));
	// The inbox shortcuts work in either mode. Undo passes the key on when
	// there's nothing to undo or you're typing.
	if (matches(e, SHORTCUTS.settle)) return once(() => settleAndMoveOn(services));
	if (matches(e, SHORTCUTS.pin)) return once(stay(() => togglePinChosen(services)));
	if (matches(e, SHORTCUTS.undo)) {
		return canUndoInbox(services) && !typing() ? once(stay(() => undoInbox(services))) : null;
	}
	// The panes are hidden in devices mode. The first two shortcuts above
	// open a pane, which brings them back, and the inbox ones need no pane,
	// so only those work there.
	const api = panes.api();
	if (!api || services.ui.getState().mode !== "projects") return null;
	// Find opens in the agent view or terminal focus is in, or the active pane's.
	if (matches(e, inTerminal(document.activeElement) ? terminalFind() : SHORTCUTS.find)) {
		const open = finderFor(document.activeElement, api.activeGroup?.element ?? null);
		return open ? once(stay(open)) : null;
	}
	if (matches(e, SHORTCUTS.goToFile)) return once(stay(() => goToFileHere(services)));
	if (matches(e, SHORTCUTS.searchFiles)) return once(stay(() => showColumn(services, "search")));
	if (matches(e, SHORTCUTS.changes)) return once(() => openChosenChanges(services));
	// The drawer opens and its tab takes the keys, or it hides and the composer does.
	if (matches(e, SHORTCUTS.terminal)) return once(() => toggleDrawer(services));
	for (const [direction, s] of Object.entries(ARROWS) as [FocusDirection, Shortcut][]) {
		if (matches(e, s)) return () => focusGroup(api, direction);
	}
	if (matches(e, SHORTCUTS.nextTab)) return () => cycleTab(api, 1);
	if (matches(e, SHORTCUTS.previousTab)) return () => cycleTab(api, -1);
	const place = tabPlace(e);
	if (place) return () => showTab(api, place);
	if (matches(e, SHORTCUTS.splitRight)) return once(() => splitPane(services, "right"));
	if (matches(e, SHORTCUTS.splitDown)) return once(() => splitPane(services, "below"));
	if (matches(e, SHORTCUTS.maximize)) return once(() => toggleMaximized(api.activeGroup));
	if (matches(e, SHORTCUTS.close)) return once(() => closePane(api));
	// Last, so a command's key never takes one of the app's.
	const command = commandForKey(services, e);
	return command && once(stay(command));
};

/**
 * The key press a shortcut reads, with Shift taken off when it holds
 * Control and Shift where a program keeps Control off a Mac. Null when
 * there's no other reading.
 */
export const throughProgram = (e: Press, at: Element | null): Press | null =>
	!onMac() && e.ctrlKey && e.shiftKey && !e.metaKey && keepsControl(at)
		? {
				key: e.key,
				code: e.code,
				ctrlKey: true,
				metaKey: false,
				altKey: e.altKey,
				shiftKey: false,
				repeat: e.repeat,
			}
		: null;

/**
 * Listens for the pane shortcuts across the window, and returns a call that
 * stops. A key the composer or an open dialog already took is left alone.
 */
export const watchShortcuts = (services: Services): (() => void) => {
	const onKey = (e: KeyboardEvent) => {
		if (e.defaultPrevented || e.isComposing) return;
		if (
			e.target instanceof Element &&
			e.target.closest('[role="dialog"], [role="alertdialog"]')
		)
			return;
		const through = throughProgram(e, document.activeElement);
		const command = commandFor(services, e) ?? (through ? commandFor(services, through) : null);
		if (!command) return;
		e.preventDefault();
		if (command()) focusActivePane(services);
	};
	window.addEventListener("keydown", onKey);
	return () => window.removeEventListener("keydown", onKey);
};
