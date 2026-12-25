// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What a window keeps for its Changes views: each agent's reader, the
// comments you haven't put in a message yet and your yes to a repository's
// git settings. The last two are in the webview's localStorage, which every
// window shares.

import { useEffect, useMemo } from "react";

import { type Services, useServices } from "@/app/services";
import { storageAt } from "@/lib/window-storage";
import type { AgentId, WorkspaceId } from "@maxhq/shared/bindings";
import { type ChangesComments, createComments } from "@maxhq/shared/changes/comments";
import { watchTurnEnds } from "@maxhq/shared/changes/follow";
import type { ChangesReader, KeptTrust } from "@maxhq/shared/changes/reader";
import { useChanges } from "@maxhq/shared/changes/shared";
import { trustIn } from "@maxhq/shared/changes/trust";
import { type ChangesViewed, createViewed } from "@maxhq/shared/changes/viewed";
import { goneAgents } from "@maxhq/shared/composer/saved-drafts";

/** The storage key of the comments. */
export const COMMENTS_KEY = "maxhq.changes-comments";
/** The storage key of the files you've viewed. */
export const VIEWED_KEY = "maxhq.changes-viewed";
/** The storage key of the yeses to a repository's git settings, for showing its changes. */
export const TRUST_KEY = "maxhq.changes-trust";
/** The storage key of the yeses for making a worktree. */
export const WORKTREE_TRUST_KEY = "maxhq.worktree-trust";

const trustStorage = storageAt(TRUST_KEY);
const worktreeTrust = storageAt(WORKTREE_TRUST_KEY);

/**
 * Your yes to what git runs as it makes a worktree of the checkout
 * `workspace` names. Git uses more of a repository's settings to write
 * files than to show changes, so the two have tokens of their own, and one
 * yes kept in the other's place would have each question come back.
 */
export const worktreeTrustOf = (workspace: () => WorkspaceId | undefined): KeptTrust =>
	trustIn(worktreeTrust, workspace);

// One of something for each window, made when it's first asked for.
const onePerWindow = <T>(make: () => T): ((services: Services) => T) => {
	const windows = new WeakMap<Services, T>();
	return (services) => {
		const held = windows.get(services);
		if (held !== undefined) return held;
		const made = make();
		windows.set(services, made);
		return made;
	};
};

/** The window's comments on changes. */
export const commentsIn = onePerWindow<ChangesComments>(() =>
	createComments(storageAt(COMMENTS_KEY))
);

/** The window's marks for the files you've viewed. */
export const viewedIn = onePerWindow<ChangesViewed>(() => createViewed(storageAt(VIEWED_KEY)));

/**
 * Has `kept`, which every window writes under `key`, drop the agents the
 * view loses and take up what other windows write. Returns a call that stops.
 */
export const watchStored = (
	services: Services,
	key: string,
	kept: { readonly drop: (agents: readonly AgentId[]) => void; readonly reload: () => void }
): (() => void) => {
	const stop = services.view.subscribe((state, previous) => {
		const gone = goneAgents(previous.view, state.view);
		if (gone.length > 0) kept.drop(gone);
	});
	const onStorage = (event: StorageEvent) => {
		if (event.key === key || event.key === null) kept.reload();
	};
	window.addEventListener("storage", onStorage);
	return () => {
		stop();
		window.removeEventListener("storage", onStorage);
	};
};

/** Keeps the window's comments and viewed marks in step with the agents and the other windows. */
export const watchReviews = (services: Services): (() => void) => {
	const stops = [
		watchStored(services, COMMENTS_KEY, commentsIn(services)),
		watchStored(services, VIEWED_KEY, viewedIn(services)),
	];
	return () => {
		for (const stop of stops) stop();
	};
};

/** Your yes to the git settings of the agent's repository, for reading its changes. */
export const trustOf = ({ view }: Pick<Services, "view">, agent: AgentId): KeptTrust =>
	trustIn(trustStorage, () => view.getState().view.tables.agent.get(agent)?.workspace);

/** The agent's changes, shared by the views in this window. */
export const useAgentChanges = (agent: AgentId): ChangesReader => {
	const { source, view } = useServices();
	const key = useMemo(() => ({ agent, trust: trustOf({ view }, agent) }), [agent, view]);
	return useChanges(source, key);
};

/** Reads the changes when `on` begins, and each time the agent's turn ends while it holds. */
export const useReadsOnTurns = (agent: AgentId, reader: ChangesReader, on: boolean): void => {
	const { view } = useServices();
	useEffect(() => {
		if (!on) return;
		reader.refresh();
		return watchTurnEnds(view, agent, reader.refresh);
	}, [agent, on, reader, view]);
};
