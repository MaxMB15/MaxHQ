// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What the agent said about its work: its last finished reply. It counts
// after you wrote something since, too, as it still explains the change.

import type { TimelineState } from "../../timeline/apply";

/** The agent's last finished reply, or null when none is loaded. */
export const lastWordsOf = ({ rows, items }: TimelineState): string | null => {
	for (let at = rows.length - 1; at >= 0; at -= 1) {
		const item = items.get(rows[at]!);
		if (item?.kind !== "assistant_message" || item.streaming) continue;
		if (item.text.trim() !== "") return item.text;
	}
	return null;
};
