// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// How big the whole interface draws, from 80% to 150%, kept on this
// computer. The webview scales everything itself, as a browser's zoom does,
// so the layout only sees a smaller or larger window. A bigger size goes as
// far as the window has room for: the layout is made for the smallest window
// the app allows, and drawing larger never leaves it less than that. The
// size you picked comes back as the window grows.

import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useStore } from "zustand";

import { holdsCommand, matches, SHORTCUTS } from "@/layout/shortcuts";
import { storageAt } from "@/lib/window-storage";
import { inApp } from "@/native/platform";
import { setZoom, zoom } from "@/native/zoom";
import { t } from "@maxhq/shared/i18n";
import { keptPref } from "@maxhq/shared/lib/kept-pref";

/** The sizes, as percentages. */
export const INTERFACE_SIZES: readonly number[] = [80, 90, 100, 110, 120, 130, 140, 150];

/** Its storage key. */
export const INTERFACE_SIZE_KEY = "maxhq.interface-size";

const USUAL = 100;

// The smallest window tauri.conf.json allows, which the layout has room in.
const ROOM = { width: 960, height: 600 };

const kept = keptPref<{ readonly size: number }>({
	storage: storageAt(INTERFACE_SIZE_KEY),
	read: (raw) => {
		const size = Number(raw);
		return { size: INTERFACE_SIZES.includes(size) ? size : USUAL };
	},
	write: ({ size }) => String(size),
	what: () => t("the interface size"),
});

/** The size a window of `width` by `height` points draws at for the one you picked, as a factor. */
export const fittingZoom = (size: number, width: number, height: number): number => {
	const wanted = size / 100;
	const room = Math.min(width / ROOM.width, height / ROOM.height);
	// Down to a whole percentage, so a drag of the window's edge changes it less.
	return wanted <= 1 ? wanted : Math.max(1, Math.min(wanted, Math.floor(room * 100) / 100));
};

let asked = 0;

/** Draws the window at the size you picked, as far as it has room. */
const apply = async (): Promise<void> => {
	if (!inApp()) return;
	const ask = ++asked;
	const { size } = kept.store.getState();
	const window = getCurrentWindow();
	const [inner, scale] = await Promise.all([window.innerSize(), window.scaleFactor()]);
	if (ask !== asked) return;
	const factor = fittingZoom(size, inner.width / scale, inner.height / scale);
	if (factor === zoom()) return;
	await getCurrentWebview().setZoom(factor);
	setZoom(factor);
};

const applySoon = (): void => void apply().catch((error) => console.warn(error));

/** Reads the size you picked. */
export const useInterfaceSize = (): number => useStore(kept.store, (s) => s.size);

/** Picks a size and saves it. */
export const setInterfaceSize = (size: number): void => {
	kept.set({ size });
	applySoon();
};

/** One size up or down, or back to the usual one with 0. */
export const stepInterfaceSize = (step: 1 | -1 | 0): void => {
	const at = INTERFACE_SIZES.indexOf(kept.store.getState().size) + step;
	setInterfaceSize(step === 0 ? USUAL : (INTERFACE_SIZES[at] ?? kept.store.getState().size));
};

// The plus sits over the equals sign on many layouts, which types it with
// Shift, and has a key of its own on others. Command and either counts.
const typesPlus = (e: KeyboardEvent): boolean => {
	const { chord, label } = SHORTCUTS.larger;
	return !chord && label !== "" && e.key === "+" && holdsCommand(e) && !e.altKey;
};

const stepOf = (e: KeyboardEvent): 1 | -1 | 0 | null => {
	if (matches(e, SHORTCUTS.larger) || typesPlus(e)) return 1;
	if (matches(e, SHORTCUTS.smaller)) return -1;
	return matches(e, SHORTCUTS.actualSize) ? 0 : null;
};

/**
 * Draws the window at the size kept, and again as the window changes, another
 * window picks one, or a key does. Returns a call that stops.
 */
export const watchInterfaceSize = (): (() => void) => {
	const onKey = (e: KeyboardEvent) => {
		if (e.defaultPrevented || e.isComposing) return;
		const step = stepOf(e);
		if (step === null) return;
		e.preventDefault();
		stepInterfaceSize(step);
	};
	const stops = [kept.follow(), kept.store.subscribe(applySoon)];
	applySoon();
	window.addEventListener("keydown", onKey);
	window.addEventListener("resize", applySoon);
	return () => {
		window.removeEventListener("keydown", onKey);
		window.removeEventListener("resize", applySoon);
		for (const stop of stops) stop();
	};
};
