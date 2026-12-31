// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Which editor this Mac's Open in buttons use: the last one picked, and the
// default editor setting, which can fix them on one editor or hide them.
// Both live in localStorage, since editors belong to this Mac, and every
// window takes up the others' changes.

import { useStore } from "zustand";

import { type Services, useServices } from "@/app/services";
import { storageAt } from "@/lib/window-storage";
import {
	type DefaultEditor,
	readDefaultEditor,
	writeDefaultEditor,
} from "@maxhq/shared/editor/open";
import { t as translate } from "@maxhq/shared/i18n";
import { type KeptPref, keptPref } from "@maxhq/shared/lib/kept-pref";
import { perSource } from "@maxhq/shared/lib/per-source";

/** The storage key for the last editor used. */
export const LAST_EDITOR_KEY = "maxhq.editor";

/** The storage key for the default editor setting. */
export const DEFAULT_EDITOR_KEY = "maxhq.editor.default";

type LastEditor = { readonly last: string | null };
type FixedEditor = { readonly fixed: DefaultEditor };

const lastOf = perSource<Services, KeptPref<LastEditor>>(() =>
	keptPref({
		storage: storageAt(LAST_EDITOR_KEY),
		read: (last) => ({ last }),
		write: ({ last }) => last ?? "",
		what: () => translate("the editor you used"),
	})
);

const fixedOf = perSource<Services, KeptPref<FixedEditor>>(() =>
	keptPref({
		storage: storageAt(DEFAULT_EDITOR_KEY),
		read: (text) => ({ fixed: readDefaultEditor(text) }),
		write: ({ fixed }) => writeDefaultEditor(fixed),
		what: () => translate("the default editor"),
	})
);

/** What MaxHQ's own editor goes by among the editors. */
export const MAXHQ_EDITOR = "maxhq";

/** Whether files open in MaxHQ's own editor, as they do until you pick another. */
export const opensInMaxhq = (services: Services): boolean => {
	const { fixed } = fixedOf(services).store.getState();
	if (fixed.kind !== "last") return fixed.kind === "editor" && fixed.id === MAXHQ_EDITOR;
	const { last } = lastOf(services).store.getState();
	return last === null || last === "" || last === MAXHQ_EDITOR;
};

/** Records the editor a pick opened. */
export const setLast = (services: Services, last: string): void => lastOf(services).set({ last });

/** Changes the default editor setting and saves it. */
export const setDefaultEditor = (services: Services, fixed: DefaultEditor): void =>
	fixedOf(services).set({ fixed });

/** Reads the last editor used, or null before the first. */
export const useLastEditor = (): string | null =>
	useStore(lastOf(useServices()).store, (s) => s.last);

/** Reads the default editor setting. */
export const useDefaultEditor = (): DefaultEditor =>
	useStore(fixedOf(useServices()).store, (s) => s.fixed);

/**
 * Takes up the editors another window saves, so every window's buttons
 * agree. Returns a function that stops.
 */
export const watchEditorPrefs = (services: Services): (() => void) => {
	const stops = [lastOf(services).follow(), fixedOf(services).follow()];
	return () => stops.forEach((stop) => stop());
};
