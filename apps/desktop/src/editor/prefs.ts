// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// How the editor looks and saves, kept on this computer for every window.

import { type Services, useServices } from "@/app/services";
import { onOffPref } from "@/settings/on-off-pref";
import { savedPref } from "@/settings/saved-pref";
import { t } from "@maxhq/shared/i18n";

/** When a file saves by itself. */
export type AutoSave = "off" | "pause" | "leave";

const what = () => t("the editor's settings");

// One of `all`, or `usual` for anything else.
const oneOf =
	<T extends string>(all: readonly T[], usual: T) =>
	(text: string | null): T =>
		all.find((one) => one === text) ?? usual;

const numberFrom = (all: readonly number[], usual: number) => (text: string | null) =>
	all.find((one) => String(one) === text) ?? usual;

/** The sizes to pick the text from, in pixels. */
export const FONT_SIZES = [10, 11, 12, 13, 14, 15, 16, 18, 20] as const;
/** The widths to pick a tab from, in spaces. */
export const TAB_SIZES = [2, 3, 4, 8] as const;

export const autoSavePref = savedPref<AutoSave>(
	"maxhq.editor.auto-save",
	what,
	oneOf(["off", "pause", "leave"], "off"),
	String
);
export const fontSizePref = savedPref<number>(
	"maxhq.editor.font-size",
	what,
	numberFrom(FONT_SIZES, 12),
	String
);
export const tabSizePref = savedPref<number>(
	"maxhq.editor.tab-size",
	what,
	numberFrom(TAB_SIZES, 4),
	String
);
export const minimapPref = onOffPref("maxhq.editor.minimap", what);
export const wordWrapPref = savedPref<boolean>(
	"maxhq.editor.word-wrap",
	what,
	(text) => text === "on",
	(on) => (on ? "on" : "off")
);

const PREFS = [autoSavePref, fontSizePref, tabSizePref, minimapPref, wordWrapPref];

/** Takes up what other windows save. Returns a call that stops. */
export const watchEditorLook = (services: Services): (() => void) => {
	const stops = PREFS.map((pref) => pref.watch(services));
	return () => stops.forEach((stop) => stop());
};

/** The options every editor here has. */
export const useLookOptions = () => {
	const services = useServices();
	const fontSize = fontSizePref.use(services);
	return {
		fontSize,
		lineHeight: Math.round(fontSize * 1.6),
		minimap: { enabled: minimapPref.use(services), renderCharacters: false },
		wordWrap: wordWrapPref.use(services) ? ("on" as const) : ("off" as const),
	};
};
