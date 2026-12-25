// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The reply a suggestion answers: the agent's last words, once they're all
// there and you haven't said anything since.

import type { TimelineState } from "../timeline/apply";
import type { LastReply } from "./suggester";

/**
 * The agent's newest finished reply with nothing from you after it, or null.
 * A message that waits, such as for memory, is no row yet, and its agent
 * reads as idle meanwhile.
 */
export const lastReplyOf = ({ rows, items, queued }: TimelineState): LastReply | null => {
	if (queued.length > 0) return null;
	for (let at = rows.length - 1; at >= 0; at -= 1) {
		const id = rows[at]!;
		const item = items.get(id);
		if (item?.kind === "user_message") return null;
		if (item?.kind !== "assistant_message") continue;
		if (item.streaming) return null;
		if (item.text.trim() !== "") return { id, text: item.text };
	}
	return null;
};
