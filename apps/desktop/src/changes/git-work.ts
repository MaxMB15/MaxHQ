// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The window's git work for its Changes views. Each command runs the way
// one typed after `!!` does, in a fresh shell for the agent and kept from
// it, so its card shows the command, what hooks print and any question.

import { useMemo } from "react";
import { useStore } from "zustand";

import { type Services, useServices, useSteadyView } from "@/app/services";
import { runSize, startedApart } from "@/composer/run-command";
import { storageAt } from "@/lib/window-storage";
import { cellSize } from "@/terminal/live";
import type { AgentId } from "@maxhq/shared/bindings";
import { gitRunner, type GitRunner } from "@maxhq/shared/changes/git-state";
import { createGitWork, type GitRun, type GitWork } from "@maxhq/shared/changes/git-work";
import { watchRunEnd } from "@maxhq/shared/terminal/run-end";
import { startApart } from "@maxhq/shared/terminal/start-run";

import { watchStored } from "./state";

/** The storage key of the commit messages and pull request forms you haven't used. */
export const COMMIT_KEY = "maxhq.commit-drafts";

// How wide a command's terminal opens, in pixels, about a card in the conversation.
const CARD_PX = 744;

const windows = new WeakMap<Services, GitWork>();

/** The window's git work. */
export const gitWorkIn = (services: Services): GitWork => {
	const held = windows.get(services);
	if (held) return held;
	const { source, view } = services;
	const now = () => view.getState().view;
	const work = createGitWork({
		start: async (agent, command) => {
			const size = runSize(CARD_PX, cellSize().width);
			const started = await startApart(source, now(), agent, command, size);
			if (started.terminal !== undefined) startedApart(started.terminal);
			return started;
		},
		watch: (agent, terminal, ended) => watchRunEnd(source, view, agent, terminal, ended),
		openPull: source.openPull,
		storage: storageAt(COMMIT_KEY),
	});
	windows.set(services, work);
	return work;
};

/** Drops the work of agents the view loses, and takes up what other windows write. */
export const watchGitWork = (services: Services): (() => void) =>
	watchStored(services, COMMIT_KEY, gitWorkIn(services));

/** Who runs the git commands for an agent's checkout, or why none can run. */
export const useGitRunner = (agent: AgentId): GitRunner => {
	const view = useSteadyView();
	return useMemo(() => gitRunner(view, agent), [view, agent]);
};

/** The work the agent's view started last, if any. */
export const useGitRun = (agent: AgentId): GitRun | null =>
	useStore(gitWorkIn(useServices()).store, (state) => state.runs[agent] ?? null);
