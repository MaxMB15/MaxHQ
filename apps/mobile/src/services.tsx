// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Hands the data source and the view store to every screen, keeps the view
// current and the drafts saved while the app runs, and lets a deleted
// agent's box, what you left on its changes and its commit message go. On the
// phone's core, it also tells the core when the app comes to the screen or
// leaves it, and when the phone changes networks. When a message didn't go
// before the app closed, it says so as the app opens.

import NetInfo from "@react-native-community/netinfo";
import { createContext, type ReactNode, useContext, useEffect, useState } from "react";
import { AppState } from "react-native";
import { useStore } from "zustand";

import { dropGoneDrafts } from "@maxhq/shared/composer/saved-drafts";
import { watchCounting } from "@maxhq/shared/counting/counting";
import type { DataSource } from "@maxhq/shared/data/source";
import { createNetworkTeller } from "@maxhq/shared/status/phone-network";
import * as hooks from "@maxhq/shared/view/hooks";
import type { EntityKind, ViewState } from "@maxhq/shared/view/replica";
import {
	connectView,
	createViewStore,
	type ViewStore,
	type ViewStoreState,
} from "@maxhq/shared/view/store";

import type { PhoneCalls } from "./data/native-source";
import { savedDrafts, watchDrafts } from "./features/agent/saved-drafts";
import { watchGitWork } from "./features/changes/git";
import { changesComments, changesViewed, watchComments } from "./features/changes/kept";
import { dropGoneBoxes } from "./features/composer/box";
import { watchUnsent } from "./features/composer/sending";
import { links } from "./platform/links";

/** What every screen reaches through `useServices`. */
export type Services = {
	/** Where the view comes from and where commands go. */
	readonly source: DataSource;
	/** The view. */
	readonly view: ViewStore;
	/** The phone's own calls, when the source is its core. */
	readonly phone: PhoneCalls | null;
};

const ServicesContext = createContext<Services | null>(null);

// Only the network's kind is read, so NetInfo needn't check the internet
// by fetching a web page. This runs before any screen listens.
NetInfo.configure({ reachabilityShouldRun: () => false });

/** Starts the view store for a source and keeps it running while mounted. */
export const ServicesProvider = ({
	source,
	phone,
	children,
}: {
	source: DataSource;
	phone: PhoneCalls | null;
	children: ReactNode;
}) => {
	const [services] = useState<Services>(() => ({ source, phone, view: createViewStore() }));
	useEffect(() => connectView(services.view, services.source), [services]);
	useEffect(() => watchDrafts(services.view, savedDrafts), [services]);
	useEffect(() => dropGoneDrafts(services.view, changesComments), [services]);
	useEffect(() => dropGoneDrafts(services.view, changesViewed), [services]);
	useEffect(() => watchGitWork(services), [services]);
	useEffect(() => watchComments(services.view), [services]);
	useEffect(() => dropGoneBoxes(services.view, services.source), [services]);
	useEffect(watchUnsent, []);
	useEffect(
		() =>
			watchCounting(services, (look) => {
				if (AppState.currentState === "active") look();
				const watch = AppState.addEventListener("change", (state) => {
					if (state === "active") look();
				});
				return () => watch.remove();
			}),
		[services]
	);
	useEffect(() => {
		const { phone } = services;
		if (!phone) return;
		const network = createNetworkTeller(
			(kind) => phone.networkChanged(kind),
			AppState.currentState === "active"
		);
		const unfollow = links.follow((state) => phone.appState(state));
		const watch = AppState.addEventListener("change", (state) => {
			if (state === "active") links.changed(state);
			// After every other listener, so a note that saves as you leave holds the links first.
			else if (state === "background") queueMicrotask(() => links.changed(state));
			network.active(state === "active");
		});
		const stop = NetInfo.addEventListener(network.network);
		return () => {
			watch.remove();
			stop();
			unfollow();
		};
	}, [services]);
	return <ServicesContext value={services}>{children}</ServicesContext>;
};

/** The source and store from the nearest `ServicesProvider`. */
export const useServices = (): Services => {
	const services = useContext(ServicesContext);
	if (!services) throw new Error("useServices needs a ServicesProvider above it");
	return services;
};

/** Reads from the view store. Select a stable value, such as `s.view`, then derive with `useMemo`. */
export const useView = <T,>(selector: (state: ViewStoreState) => T): T =>
	useStore(useServices().view, selector);

/**
 * The view, kept the same while agents only spend tokens. A streaming agent
 * changes its last activity time and context tokens several times a second,
 * so a part that shows neither reads the view here.
 */
export const useSteadyView = (): ViewState => hooks.useSteadyView(useServices().view);

/** The view, kept the same until one of `kinds` changes, a list that stays the same between renders. */
export const useViewOf = (kinds: readonly EntityKind[]): ViewState =>
	hooks.useViewOf(useServices().view, kinds);

/** Reads `select` from the view, and draws again only once `same` says the result changed. */
export const useViewKept = <T,>(select: (view: ViewState) => T, same: (a: T, b: T) => boolean): T =>
	hooks.useViewKept(useServices().view, select, same);

/** Whether the app is in front, rather than in the background or behind a system sheet. */
export const useAppActive = (): boolean => {
	const [active, setActive] = useState(() => AppState.currentState === "active");
	useEffect(() => {
		const watch = AppState.addEventListener("change", (state) => setActive(state === "active"));
		return () => watch.remove();
	}, []);
	return active;
};
