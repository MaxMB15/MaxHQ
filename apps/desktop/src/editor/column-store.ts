// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The editor's column: which of its views shows, on which checkout, and how
// wide it is. While it's open it stands where an agent's sub-agents do, and
// they come back once it closes. It follows the pane you're in, so going to
// another agent goes to its files.

import { useEffect, useRef } from "react";
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";

import type { Services } from "@/app/services";
import { paneParams } from "@/layout/pane-id";
import { panesOf } from "@/layout/panes";
import { storageAt } from "@/lib/window-storage";
import { savedPref } from "@/settings/saved-pref";
import type { FilesAt } from "@maxhq/shared/bindings";
import { t } from "@maxhq/shared/i18n";
import { storedValue } from "@maxhq/shared/lib/kept-pref";
import { perSource } from "@maxhq/shared/lib/per-source";

import { checkoutOf, keyOf } from "./sessions";

/** A view of the column. */
export type ColumnView = "explorer" | "search" | "changes";

export type Column = {
	readonly open: boolean;
	readonly view: ColumnView;
	readonly at: FilesAt | null;
	/** The row to point out, and the ask it came with. */
	readonly row: { readonly path: string; readonly count: number } | null;
	/** Counts the times a key asked for the view, which then takes your keys. */
	readonly asked: number;
};

const VIEWS: readonly ColumnView[] = ["explorer", "search", "changes"];

// The view the column was open on, so it's there again after a restart.
const openOn = storedValue<ColumnView | null>({
	storage: storageAt("maxhq.editor.open"),
	read: (text) => VIEWS.find((view) => view === text) ?? null,
	write: (view) => view ?? "",
	what: () => t("whether the Explorer is open"),
});

const storeOf = perSource<Services, StoreApi<Column>>(() => {
	const view = openOn.load();
	const store = createStore<Column>(() => ({
		open: view !== null,
		view: view ?? "explorer",
		at: null,
		row: null,
		asked: 0,
	}));
	store.subscribe((now, before) => {
		if (now.open !== before.open || now.view !== before.view)
			openOn.save(now.open ? now.view : null);
	});
	return store;
});

export const useColumn = (services: Services): Column => useStore(storeOf(services));

/** What the column shows now. */
export const columnOf = (services: Services): Column => storeOf(services).getState();

/** The checkout of the pane you're in, or of the agent you picked. */
export const checkoutHere = (services: Services): FilesAt | null => {
	const active = panesOf(services).api()?.activePanel;
	const params = active ? paneParams(active.id) : null;
	if (params?.kind === "editor") return params.at;
	const agent = params && "agent" in params ? params.agent : services.ui.getState().selectedAgent;
	const known = agent !== null && services.view.getState().view.tables.agent.has(agent);
	return known ? checkoutOf(services, agent) : null;
};

/** Shows a view of the column on a checkout, the one you're in unless it says. */
export const showColumn = (
	services: Services,
	view: ColumnView,
	at: FilesAt | null = checkoutHere(services)
): void => {
	services.ui.setState({ mode: "projects", pullsOf: null });
	storeOf(services).setState((now) => ({
		open: true,
		view,
		at: at ?? now.at,
		asked: now.asked + 1,
	}));
};

// The last ask a view took your keys for.
const met = new WeakMap<Services, number>();

/** Runs `take` once for each time a key or a button asked for the view that's shown. */
export const useAsked = (services: Services, take: () => void): void => {
	const { asked } = useColumn(services);
	const latest = useRef(take);
	useEffect(() => {
		latest.current = take;
	});
	useEffect(() => {
		// Another agent's files coming up isn't an ask.
		if ((met.get(services) ?? 0) === asked) return;
		met.set(services, asked);
		latest.current();
	}, [services, asked]);
};

/** Shows a file's or a folder's row in the Explorer. */
export const showInExplorer = (services: Services, at: FilesAt, path: string): void => {
	showColumn(services, "explorer", at);
	storeOf(services).setState(({ asked }) => ({ row: { path, count: asked } }));
};

/** Closes the column. */
export const closeColumn = (services: Services): void =>
	storeOf(services).setState({ open: false });

/** Has the column go where the pane you're in is. Returns a call that stops. */
export const followPanes = (services: Services): (() => void) => {
	const look = () => {
		const store = storeOf(services);
		const at = checkoutHere(services);
		const now = store.getState().at;
		if (at && (now === null || keyOf(at) !== keyOf(now))) store.setState({ at });
	};
	let watching: { dispose: () => void } | null = null;
	const stopPanes = panesOf(services).watch((api) => {
		watching?.dispose();
		watching = api?.onDidActivePanelChange(look) ?? null;
		if (api) look();
	});
	const stopUi = services.ui.subscribe((state, before) => {
		if (state.selectedAgent !== before.selectedAgent) look();
	});
	return () => {
		watching?.dispose();
		stopPanes();
		stopUi();
	};
};

/** The column's least, usual and most width. */
export const COLUMN_WIDTH = { least: 180, usual: 260, most: 560 } as const;

/** A width the column can have. */
export const clampColumn = (width: number): number =>
	Math.round(Math.min(COLUMN_WIDTH.most, Math.max(COLUMN_WIDTH.least, width)));

/** How wide the column is. */
export const columnWidthPref = savedPref<number>(
	"maxhq.editor.column",
	() => t("the Explorer's width"),
	(text) => {
		const width = Number(text);
		return text !== null && Number.isFinite(width) ? clampColumn(width) : COLUMN_WIDTH.usual;
	},
	String
);
