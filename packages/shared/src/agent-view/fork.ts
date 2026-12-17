// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// "Fork from here", the same on the desktop and the phone: which agents can
// be forked, the fork on its way or why there was none, and the words for
// it. A long conversation takes up to a minute to copy, so the state is
// kept per turn outside the row that shows it, and a second press while one
// runs does nothing.

import { useCallback } from "react";
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";

import type { Activity, AgentId, ItemId, TurnId } from "../bindings";
import type { DataSource } from "../data/source";
import { t } from "../i18n";
import { reasonOf } from "../lib/outcome";
import { type Forkable, forkTurnAt } from "../timeline/fork-turn";
import type { TimelineStore } from "../timeline/store";
import type { ViewState } from "../view/replica";
import { deviceName, dispatcherHomes, isDispatcher } from "../view/select";

// The states in which the newest turn isn't over. One that waits on its
// sub-agents or a wakeup has ended its turn.
const RUNNING: ReadonlySet<Activity["state"]> = new Set([
	"busy",
	"busy_in_subagents",
	"needs_input",
]);

/**
 * Which of an agent's turns can be forked after. Only a lead agent on
 * Claude Code or Codex forks, and the dispatcher doesn't.
 */
export const forkableTurns = (view: ViewState, id: AgentId): Forkable => {
	const agent = view.tables.agent.get(id);
	if (!agent || agent.parent !== null) return "none";
	if (agent.vendor !== "claude" && agent.vendor !== "codex") return "none";
	if (isDispatcher(dispatcherHomes(view), agent)) return "none";
	return RUNNING.has(agent.activity.state) ? "earlier" : "any";
};

/** A fork on its way, or why the last try made none. */
export type ForkState =
	{ readonly state: "working" } | { readonly state: "failed"; readonly reason: string };

type Forks = ReadonlyMap<string, ForkState>;

const stores = new WeakMap<DataSource, StoreApi<Forks>>();

const storeOf = (source: DataSource): StoreApi<Forks> => {
	let store = stores.get(source);
	if (!store) {
		store = createStore<Forks>(() => new Map());
		stores.set(source, store);
	}
	return store;
};

const keyOf = (agent: AgentId, turn: TurnId): string => `${agent} ${turn}`;

/**
 * Forks an agent after a turn and gives the new agent's ID. Null when it
 * didn't, with the reason kept for the row to show, and when a fork after
 * that turn is on its way already.
 */
export const forkAfter = async (
	source: DataSource,
	view: ViewState,
	agent: AgentId,
	turn: TurnId
): Promise<AgentId | null> => {
	const store = storeOf(source);
	const key = keyOf(agent, turn);
	if (store.getState().get(key)?.state === "working") return null;
	const put = (state: ForkState | null) => {
		const forks = new Map(store.getState());
		if (state) forks.set(key, state);
		else forks.delete(key);
		store.setState(forks, true);
	};
	put({ state: "working" });
	try {
		const made = await source.forkAgent(agent, turn);
		put(made === null ? { state: "failed", reason: needsUpdate(view, agent) } : null);
		return made;
	} catch (error) {
		put({ state: "failed", reason: reasonOf(error) });
		return null;
	}
};

const needsUpdate = (view: ViewState, agent: AgentId): string => {
	const workspace = view.tables.agent.get(agent)?.workspace;
	const device = workspace && view.tables.workspace.get(workspace)?.device;
	return t("Update maxd on {{device}} to fork an agent there.", {
		device: device ? deviceName(view, device) : t("the device"),
	});
};

/** How the fork after a turn stands, or null when there's nothing to say. */
export const useForkState = (source: DataSource, agent: AgentId, turn: TurnId): ForkState | null =>
	useStore(storeOf(source), (forks) => forks.get(keyOf(agent, turn)) ?? null);

/** The turn to fork after from the reply in row `id`, or null when its button doesn't show. */
export const useForkTurn = (store: TimelineStore, id: ItemId, forkable: Forkable): TurnId | null =>
	useStore(
		store,
		useCallback((state) => forkTurnAt(state, id, forkable), [id, forkable])
	);

/** The words for forking, in the interface's language. */
export const FORK_WORDS = {
	get label() {
		return t("Fork from here");
	},
	get working() {
		return t("Forking");
	},
	/** What it makes and what it costs. */
	get about() {
		return t(
			"Starts a new agent with the conversation up to here, in the same folder. It costs nothing until you write. Your first message then makes it read the whole conversation again."
		);
	},
};
