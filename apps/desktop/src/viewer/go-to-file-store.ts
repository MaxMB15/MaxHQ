// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Which agent's files Go to a file looks through, while it's open.

import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";

import { type Services, useServices } from "@/app/services";
import { checkoutHere } from "@/editor/column-store";
import type { AgentId } from "@maxhq/shared/bindings";

type Asked = { readonly agent: AgentId | null };

const stores = new WeakMap<Services, StoreApi<Asked>>();

const storeOf = (services: Services): StoreApi<Asked> => {
	const held = stores.get(services);
	if (held) return held;
	const store = createStore<Asked>(() => ({ agent: null }));
	stores.set(services, store);
	return store;
};

/** Asks which of the agent's files to open, or closes with null. */
export const goToFile = (services: Services, agent: AgentId | null): void =>
	storeOf(services).setState({ agent });

/** Asks which file of the checkout you're in to open. */
export const goToFileHere = (services: Services): void => {
	const at = checkoutHere(services);
	const agent = at?.kind === "agent" ? at.agent : services.ui.getState().selectedAgent;
	if (agent !== null) goToFile(services, agent);
};

/** The agent whose files are asked about, or null. */
export const useGoToFile = (): AgentId | null =>
	useStore(storeOf(useServices()), (state) => state.agent);
