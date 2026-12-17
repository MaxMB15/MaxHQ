// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The messages "Edit from here" can take an agent back to: yours that
// started a turn. One you steered in joined a turn that ran, and one in
// the queue hasn't gone yet.

import type { TimelineItem, TurnId } from "../bindings";
import type { TimelineState } from "./apply";

/** The turn a message of yours started, or null for any other item. */
export const startedTurn = (item: TimelineItem): TurnId | null =>
	item.kind === "user_message" &&
	item.delivery === "sent" &&
	item.status !== "pending" &&
	item.parent === null
		? item.turn
		: null;

/** The turn your last message started, or null when none is loaded. */
export const lastStartedTurn = ({
	rows,
	items,
}: Pick<TimelineState, "rows" | "items">): TurnId | null => {
	for (let i = rows.length - 1; i >= 0; i--) {
		const item = items.get(rows[i]!);
		const turn = item ? startedTurn(item) : null;
		if (turn !== null) return turn;
	}
	return null;
};
