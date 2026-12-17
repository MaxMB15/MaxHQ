// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The agents you opened last on this computer, for the command palette.
// They live in localStorage, read when the palette opens, so every window
// adds to the same list.

import type { Services } from "@/app/services";
import type { AgentId } from "@maxhq/shared/bindings";
import { opened, readRecent } from "@maxhq/shared/palette/recent";

/** The storage key. */
export const RECENT_KEY = "maxhq.recent-agents";

/** The agents opened last, newest first, or none when storage can't say. */
export const loadRecent = (): readonly AgentId[] => {
	try {
		return readRecent(localStorage.getItem(RECENT_KEY));
	} catch {
		return [];
	}
};

/** Adds each agent you open or move to. Returns the call that stops. */
export const watchRecent = (services: Services): (() => void) =>
	services.ui.subscribe(({ selectedAgent }, before) => {
		if (selectedAgent === null || selectedAgent === before.selectedAgent) return;
		const { view } = services.view.getState();
		try {
			localStorage.setItem(
				RECENT_KEY,
				JSON.stringify(opened(loadRecent(), view, selectedAgent))
			);
		} catch (error) {
			console.warn("Couldn't save the agents you opened last", error);
		}
	});
