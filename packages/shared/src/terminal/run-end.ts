// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Hears how a command run for an agent ended, from its terminal or its
// card, whichever says so first. It holds the agent's timeline open until
// then, so a hook that takes half an hour is heard with no view open.

import type { AgentId, TerminalId } from "../bindings";
import type { DataSource } from "../data/source";
import { leaseTimeline } from "../timeline/registry";
import type { ViewStore } from "../view/store";
import type { ExitedStatus } from "./ended";
import { runStatus, userRunOf } from "./output";
import { terminalById } from "./select";

/**
 * Calls `ended` once with how the command ended, or with null when its
 * terminal went and no card says. Returns a call that stops listening.
 */
export const watchRunEnd = (
	source: DataSource,
	view: ViewStore,
	agent: AgentId,
	terminal: TerminalId,
	ended: (status: ExitedStatus | null) => void
): (() => void) => {
	const { timeline, release } = leaseTimeline(source, agent);
	let seen = false;
	let over = false;
	const stops: (() => void)[] = [];
	const stop = () => {
		if (over) return;
		over = true;
		for (const each of stops) each();
		release();
	};
	const look = () => {
		if (over) return;
		const held = terminalById(view.getState().view, terminal);
		const state = timeline.store.getState();
		const item = userRunOf(state, terminal);
		seen ||= held !== undefined;
		const status = runStatus(held, item);
		const gone = seen && !held && !item && state.status === "ready";
		if (status?.state !== "exited" && !gone) return;
		stop();
		ended(status?.state === "exited" ? status : null);
	};
	stops.push(view.subscribe(look), timeline.store.subscribe(look));
	look();
	return stop;
};
