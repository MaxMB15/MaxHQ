// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The phone's git work for its Changes screens, one for the app. Each
// command runs the way one typed after `!!` does, in a shell of its own and
// kept from the agent. The phone shows no live terminal, so a command's size
// is one its hooks' output reads well at. What you typed is in a file in the
// app's documents until it's used.

import { pushQuestion } from "@maxhq/shared/changes/git-form";
import { createGitWork, type GitWork } from "@maxhq/shared/changes/git-work";
import { laterStorage } from "@maxhq/shared/lib/later-storage";
import type { TerminalSize } from "@maxhq/shared/terminal/requests";
import { watchRunEnd } from "@maxhq/shared/terminal/run-end";
import { startApart } from "@maxhq/shared/terminal/start-run";

import { documentStorage } from "../../platform/storage";
import type { Services } from "../../services";
import { confirm } from "../../ui/choose";
import { watchDrafts } from "../agent/saved-drafts";

const SIZE: TerminalSize = { cols: 80, rows: 24 };

const storage = laterStorage(documentStorage("commit-drafts.json"));

const held = new WeakMap<Services, GitWork>();

/** The app's git work. */
export const gitWorkIn = (services: Services): GitWork => {
	const known = held.get(services);
	if (known) return known;
	const { source, view } = services;
	const work = createGitWork({
		start: (agent, command) => startApart(source, view.getState().view, agent, command, SIZE),
		watch: (agent, terminal, ended) => watchRunEnd(source, view, agent, terminal, ended),
		openPull: source.openPull,
		storage,
	});
	held.set(services, work);
	return work;
};

/** Drops the work of agents the view loses, and writes what you typed as the app leaves the screen. */
export const watchGitWork = (services: Services): (() => void) =>
	watchDrafts(services.view, { drop: gitWorkIn(services).drop, flush: storage.flush });

/** Runs `go` at once, or for a branch others start from once you agree to push there. */
export const whenPushAgreed = (
	{ target, asks }: { readonly target: { readonly to: string }; readonly asks: boolean },
	go: () => void
): void => {
	if (!asks) return go();
	const { title, detail, action } = pushQuestion(target.to);
	confirm({ title, detail }, action, go);
};
