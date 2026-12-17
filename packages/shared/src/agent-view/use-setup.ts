// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The line above the composer about a worktree's setup command, as both
// apps show it: what it reads from the view and the conversation, and the
// failed ones you dismissed, by their card in the timeline. Each app keeps
// those where they outlive a restart. Only the newest are kept, and one
// that fails again has a card of its own.

import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { createStore, type StoreApi } from "zustand/vanilla";

import type { Agent, ItemId } from "../bindings";
import type { DraftStorage } from "../composer/saved-drafts";
import type { TimelineStore } from "../timeline/store";
import type { ViewStore } from "../view/store";
import { worktreeKitOn } from "../workspaces/worktrees";

import { type SetupLook, setupOf } from "./worktree-setup";

/** How many dismissed lines are kept. */
export const KEPT_SETUPS = 50;

/** The failed setup commands whose line you dismissed. */
export type DismissedSetups = {
	readonly store: StoreApi<{ readonly dismissed: readonly ItemId[] }>;
	/** Dismisses the line about the setup command with this card. */
	readonly dismiss: (card: ItemId) => void;
};

/** The ones kept in `storage`. */
export const createDismissedSetups = (storage: DraftStorage): DismissedSetups => {
	const read = (): readonly ItemId[] => {
		try {
			const value: unknown = JSON.parse(storage.read() ?? "[]");
			return Array.isArray(value) ? value.filter((id) => typeof id === "string") : [];
		} catch {
			return [];
		}
	};
	const store = createStore<{ readonly dismissed: readonly ItemId[] }>(() => ({
		dismissed: read(),
	}));
	return {
		store,
		dismiss: (card) => {
			// Read again, since another window may have dismissed one since.
			const dismissed = [card, ...read().filter((id) => id !== card)].slice(0, KEPT_SETUPS);
			store.setState({ dismissed });
			try {
				storage.write(JSON.stringify(dismissed));
			} catch (error) {
				console.warn("Couldn't save which setup lines you dismissed", error);
			}
		},
	};
};

/**
 * What the line shows for `agent`, or null when there's nothing to say or
 * you dismissed it. A failure from before the conversation's loaded part is
 * in its notice there.
 */
export const useSetupLook = (
	view: ViewStore,
	timeline: TimelineStore,
	agent: Agent,
	setups: DismissedSetups
): SetupLook | null => {
	const kept = useStore(view, (s) => {
		const workspace = s.view.tables.workspace.get(agent.workspace);
		return workspace && agent.worktree
			? worktreeKitOn(s.view, workspace.project, workspace.device).setup
			: null;
	});
	const look = useStore(
		timeline,
		useShallow((s) => setupOf(agent, kept, s.items.values()))
	);
	const dismissed = useStore(setups.store, (s) => s.dismissed);
	if (look?.state !== "failed") return look;
	return look.card === null || dismissed.includes(look.card) ? null : look;
};
