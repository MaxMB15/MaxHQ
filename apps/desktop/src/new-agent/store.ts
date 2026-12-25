// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Whether the window's new-agent form is open, and for which project, the
// draft it left and what you picked last. The sidebar and the shortcut open
// it, and the form closes it.

import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";

import { type Services, useServices } from "@/app/services";
import { storageAt } from "@/lib/window-storage";
import type { ProjectId } from "@maxhq/shared/bindings";
import { perSource } from "@maxhq/shared/lib/per-source";
import { lastStartsIn } from "@maxhq/shared/new-agent/last-starts";
import { createFormDrafts, type FormDrafts } from "@maxhq/shared/new-agent/use-form";

/** What you typed in a form you closed without starting, for the window's next one. */
export const draftsOf = perSource<Services, FormDrafts>(createFormDrafts);

/** What you picked the last time you started an agent, kept on this computer. */
export const lastStarts = lastStartsIn(storageAt("maxhq.last-starts"));

/** The form's state. */
export type NewAgentState = {
	readonly open: boolean;
	/** The project it opened for, or null to start from the one you're looking at. */
	readonly project: ProjectId | null;
	/** Whether it opened on the fields that clone a repository. */
	readonly clone: boolean;
	/** Counts each opening, so the form reads the draft and the last starts every time. */
	readonly opened: number;
};

const stores = new WeakMap<Services, StoreApi<NewAgentState>>();

/** The new-agent form's store for one window. */
export const newAgentOf = (services: Services): StoreApi<NewAgentState> => {
	let store = stores.get(services);
	if (!store) {
		store = createStore<NewAgentState>(() => ({
			open: false,
			project: null,
			clone: false,
			opened: 0,
		}));
		stores.set(services, store);
	}
	return store;
};

/** The project of the agent you're looking at, if it has one. */
export const lookingAt = (services: Services): ProjectId | null => {
	const id = services.ui.getState().selectedAgent;
	const { tables } = services.view.getState().view;
	const agent = id ? tables.agent.get(id) : undefined;
	return (agent && tables.workspace.get(agent.workspace)?.project) ?? null;
};

/**
 * Opens the form, for a project or for the one you're looking at, or with
 * `clone` on the fields for a repository no device has yet.
 */
export const openNewAgent = (
	services: Services,
	project?: ProjectId | null,
	clone: boolean = false
): void =>
	newAgentOf(services).setState((s) => ({
		open: true,
		project: project ?? lookingAt(services),
		clone,
		opened: s.opened + 1,
	}));

/** Closes the form. */
export const closeNewAgent = (services: Services): void =>
	newAgentOf(services).setState({ open: false });

/** Reads the form's state. */
export const useNewAgent = <T>(selector: (state: NewAgentState) => T): T =>
	useStore(newAgentOf(useServices()), selector);
