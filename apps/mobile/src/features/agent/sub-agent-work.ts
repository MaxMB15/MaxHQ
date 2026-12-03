// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// When a sub-agent card reads the sub-agent's own timeline to count its
// tool calls: while it runs, or while its report shows. An open timeline
// keeps its agent's CLI from being let go, so a feed of finished cards
// opens none. A card that ended shows the count it had when it last
// looked, kept like a row's other state.

import { isOpen } from "@maxhq/shared/agent-view/format";
import { keep, keptValue } from "@maxhq/shared/agent-view/kept";
import type { Work } from "@maxhq/shared/agent-view/subagent";
import type { ItemId, ItemStatus } from "@maxhq/shared/bindings";

const KEY = "sub-agent-work:";

const UNCOUNTED: Work = { tools: null, partial: false, now: null };

/** Whether a card with this status reads its sub-agent's timeline, given whether its report shows. */
export const readsOwnTimeline = (status: ItemStatus, reportShown: boolean): boolean =>
	isOpen(status) || reportShown;

/** What the card last counted for its sub-agent, without the step it was on. */
export const lastWork = (card: ItemId): Work =>
	keptValue<Work | null>(KEY + card, null) ?? UNCOUNTED;

/** Keeps what the card counted, for once it stops reading the timeline. */
export const keepWork = (card: ItemId, work: Work) => {
	if (work.tools !== null) keep(KEY + card, { ...work, now: null });
};
