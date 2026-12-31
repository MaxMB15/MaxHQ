// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Hands the data source and the two stores to every component, and runs the
// work that lives as long as the window: keeping the view current, opening
// an agent when a notification asks, telling the backend what the panes
// show, noticing auto-settles, saving which shelves are open and which
// agents you opened last, keeping the drafts and the comments on changes
// saved, taking up sidebar, editor, typing, port prompt and dispatcher
// settings other windows save, giving every plain field the typing
// settings, handing a run to its lead once one binds it, keeping the Dock
// badge's count, and opening the links the window stayed away from.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	createContext,
	type ReactNode,
	useContext,
	useEffect,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { useStore } from "zustand";

import type { DataSource } from "@maxhq/shared/data/source";
import { floatingCards } from "@/agent-view/cards-pref";
import { watchEditorPrefs } from "@/agent-view/editor-prefs";
import { stepsPref } from "@/agent-view/steps-pref";
import { turnEditsPref } from "@/agent-view/turn-edits-pref";
import { watchGitWork } from "@/changes/git-work";
import { draftByPref } from "@/changes/draft-pref";
import { oneColumnPref, whitespacePref } from "@/changes/look-prefs";
import { watchReviews } from "@/changes/state";
import { useComposerNative } from "@/composer/native";
import { watchDocumentTyping, watchTypingPrefs } from "@/composer/typing-prefs";
import { watchDrafts } from "@/composer/saved-drafts";
import { watchEditor } from "@/editor/watch";
import { watchDispatcherPrefs } from "@/header/dispatcher-prefs";
import { watchShown } from "@/layout/shown";
import { watchDockBadge } from "@/native/dock-badge";
import { watchPageLinks } from "@/native/page-links";
import { watchRecent } from "@/palette/recent";
import { portPrompts } from "@/ports/prompts-prefs";
import { watchLinger } from "@/settings/linger-prefs";
import { showDeviceCard } from "@/settings/store";
import { noticesOf } from "@/sidebar/notices";
import { loadShelves, watchShelves } from "@/sidebar/open-shelves";
import { watchPrefs } from "@/sidebar/prefs";
import { watchDictationKey } from "@/speech/keys";
import { watchSpeech } from "@/speech/store";
import { showRunGate } from "@/sidebar/run-gate-store";
import { pullOfWait } from "@maxhq/shared/pulls/waits";
import { showRestart } from "@/header/restart-list";
import { lowDiskClicked } from "@maxhq/shared/notices/low-disk";
import { restartClicked, restartOf } from "@maxhq/shared/notices/restart";
import { watchAutoSettles } from "@maxhq/shared/ui/inbox-notice";
import { watchHandOver } from "@maxhq/shared/workflow/hand-over";
import { type UiActions, type UiState, type UiStore, createUiStore } from "@maxhq/shared/ui/store";
import {
	connectView,
	createViewStore,
	type ViewStore,
	type ViewStoreState,
} from "@maxhq/shared/view/store";
import { type EntityKind, samePastPace, type ViewState } from "@maxhq/shared/view/replica";
import { watchWindowCounting } from "@/counting/watch";
import { goToWaiting, openAgent } from "./open-agent";

/** What every component reaches through `useServices`. */
export type Services = {
	/** Where the view comes from and where commands go. */
	readonly source: DataSource;
	/** The view. */
	readonly view: ViewStore;
	/** The window's own state. */
	readonly ui: UiStore;
};

const ServicesContext = createContext<Services | null>(null);

/** Starts the stores for a source and keeps them running while mounted. */
export const ServicesProvider = ({
	source,
	ui,
	children,
}: {
	source: DataSource;
	/** A store to start from, for tests. */
	ui?: UiStore;
	children: ReactNode;
}) => {
	const [services] = useState<Services>(() => ({
		source,
		view: createViewStore(),
		ui: ui ?? createUiStore({ openShelves: loadShelves() }),
	}));
	const [queries] = useState(
		() => new QueryClient({ defaultOptions: { queries: { retry: false } } })
	);

	useEffect(() => connectView(services.view, services.source), [services]);

	useEffect(() => {
		let stopped = false;
		let stop: (() => void) | undefined;
		services.source
			.onFocusAgent((agent) => {
				const { view } = services.view.getState();
				// A notification about a run that waits for your review names
				// the run's gate where an agent would be, so it opens the card.
				if (view.tables.run_gate.has(agent)) {
					showRunGate(services, agent);
					return;
				}
				// One about a merge that waited names the wait, so it opens
				// the PR.
				const wait = view.tables.merge_wait.get(agent);
				if (wait) {
					services.ui.getState().openPull(pullOfWait(wait));
					return;
				}
				// One about a device names it: a low disk opens the device's
				// finished work, and a restart the list of the agents it cut
				// off.
				const device = restartClicked(view, agent);
				if (device !== null) {
					if (lowDiskClicked(view, device)) {
						showDeviceCard(services, device, "clean-up");
						return;
					}
					const shown = restartOf(view, device);
					if (shown) showRestart(services, shown);
					return;
				}
				openAgent(services, agent);
				// A notification about something it waits on opens at that card.
				goToWaiting(services, agent);
			})
			.then((unsubscribe) => {
				if (stopped) unsubscribe();
				else stop = unsubscribe;
			}, console.error);
		return () => {
			stopped = true;
			stop?.();
		};
	}, [services]);

	useEffect(() => watchShown(services), [services]);

	useEffect(() => watchAutoSettles(noticesOf(services)), [services]);

	useEffect(() => watchPrefs(services), [services]);

	useEffect(() => watchEditorPrefs(services), [services]);

	useEffect(() => watchEditor(services), [services]);

	useEffect(() => watchTypingPrefs(services), [services]);

	useEffect(() => portPrompts.watch(services), [services]);

	useEffect(() => turnEditsPref.watch(services), [services]);

	useEffect(() => stepsPref.watch(services), [services]);

	useEffect(() => floatingCards.watch(services), [services]);

	useEffect(() => watchLinger(), []);

	useEffect(() => watchWindowCounting(services), [services]);

	const nativeSpelling = useComposerNative().hasNativeSpelling();
	useEffect(() => watchDocumentTyping(services, nativeSpelling), [services, nativeSpelling]);

	useEffect(() => watchDispatcherPrefs(services), [services]);

	useEffect(() => watchSpeech(services), [services]);

	useEffect(() => watchDictationKey(services), [services]);

	useEffect(() => watchShelves(services), [services]);

	useEffect(() => watchRecent(services), [services]);

	useEffect(() => watchDrafts(services), [services]);

	useEffect(() => watchReviews(services), [services]);
	useEffect(() => oneColumnPref.watch(services), [services]);
	useEffect(() => whitespacePref.watch(services), [services]);
	useEffect(() => draftByPref.watch(services), [services]);

	useEffect(() => watchGitWork(services), [services]);

	useEffect(() => watchHandOver(services.view, services.ui), [services]);

	useEffect(() => watchDockBadge(services), [services]);

	useEffect(() => watchPageLinks(services), [services]);

	return (
		<QueryClientProvider client={queries}>
			<ServicesContext value={services}>{children}</ServicesContext>
		</QueryClientProvider>
	);
};

/** The source and stores from the nearest `ServicesProvider`. */
export const useServices = (): Services => {
	const services = useContext(ServicesContext);
	if (!services) throw new Error("useServices needs a ServicesProvider above it");
	return services;
};

/** The services, or null outside a `ServicesProvider`, such as an editor on its own in a test. */
export const useServicesIfAny = (): Services | null => useContext(ServicesContext);

/** Reads from the view store. Select a stable value, such as `s.view`, then derive with `useMemo`. */
export const useView = <T,>(selector: (state: ViewStoreState) => T): T =>
	useStore(useServices().view, selector);

/**
 * The view, kept the same until one of `kinds` changes, so a part that
 * reads only those tables skips the deltas for every other. `kinds` is a
 * list that stays the same from render to render.
 */
export const useViewOf = (kinds: readonly EntityKind[]): ViewState => {
	const store = useServices().view;
	const last = useRef<ViewState | null>(null);
	const get = () => {
		const now = store.getState().view;
		const held = last.current;
		if (held && kinds.every((kind) => held.tables[kind] === now.tables[kind])) return held;
		last.current = now;
		return now;
	};
	return useSyncExternalStore(store.subscribe, get, get);
};

/**
 * The view, kept the same while the only changes are agents' last activity
 * time and context tokens. A streaming agent's manager sends those up to
 * four times a second, and each send would otherwise render every part
 * that reads the whole view in every pane. Only for parts that show
 * neither, for any agent they read from the view: a part that shows them
 * reads its agent on its own.
 */
export const useSteadyView = (): ViewState => useSteady(itself);

const itself = (view: ViewState) => view;

/** Reads from the steady view, see `useSteadyView`. Select a stable value, such as one agent. */
export const useSteady = <T,>(select: (view: ViewState) => T): T => {
	const store = useServices().view;
	const get = () => select(steadyView(store));
	return useSyncExternalStore(store.subscribe, get, get);
};

// Each store keeps one steady view for every part that reads it, so a send
// is compared once rather than once per part in every pane. `seen` is the
// last view looked at and `shown` the one handed out. Each view is compared
// with the one just before it, so drift adds up only in the paced fields.
const steadyViews = new WeakMap<ViewStore, { seen: ViewState; shown: ViewState }>();

/** The steady view of a store, as `useSteadyView` reads it. */
export const steadyView = (store: ViewStore): ViewState => {
	const now = store.getState().view;
	const held = steadyViews.get(store);
	if (held && held.seen === now) return held.shown;
	if (held && samePastPace(held.seen, now)) {
		held.seen = now;
		return held.shown;
	}
	steadyViews.set(store, { seen: now, shown: now });
	return now;
};

/** Reads from the window's store. */
export const useUi = <T,>(selector: (state: UiState & UiActions) => T): T =>
	useStore(useServices().ui, selector);
