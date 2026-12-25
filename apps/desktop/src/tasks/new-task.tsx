// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The New task form over the window, for the command palette. The page with
// every task and an agent's own list hold the same form.

import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";

import { type Services, useServices } from "@/app/services";

import { type Editing, TaskEditor } from "./editor";

const NEW: Editing = { task: null, home: null };

const stores = new WeakMap<Services, StoreApi<{ readonly editing: Editing | null }>>();

const storeOf = (services: Services) => {
	let store = stores.get(services);
	if (!store) {
		store = createStore<{ readonly editing: Editing | null }>(() => ({ editing: null }));
		stores.set(services, store);
	}
	return store;
};

/** Opens the form for a new task. */
export const openNewTask = (services: Services): void =>
	storeOf(services).setState({ editing: NEW });

/** The form, while it's open. */
export const NewTaskHost = () => {
	const store = storeOf(useServices());
	const editing = useStore(store, (s) => s.editing);
	return <TaskEditor editing={editing} onClose={() => store.setState({ editing: null })} />;
};
