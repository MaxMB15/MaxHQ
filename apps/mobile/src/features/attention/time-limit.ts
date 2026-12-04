// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What the Time limit sheet shows for the time its fields hold: the quick
// picks with the one that matches marked, when the access would end, and
// the confirm button, or why it can't confirm.

import {
	allowForLabel,
	durationLabel,
	endsAtLine,
	presetOf,
	TIME_LIMIT_PRESETS,
	type TimeLimitDraft,
	timeLimitAnswer,
	timeLimitFrom,
} from "@maxhq/shared/agent-access/time-limit";
import type { AttentionAnswer, Timestamp } from "@maxhq/shared/bindings";

/** One quick pick. */
export type TimeLimitPick = {
	readonly minutes: number;
	readonly label: string;
	/** Whether the fields hold it. */
	readonly picked: boolean;
};

/** The sheet, for what its fields hold. */
export type TimeLimitShown = {
	readonly picks: readonly TimeLimitPick[];
	/** The answer the confirm button sends, or null while the fields don't hold a time maxd takes. */
	readonly answer: AttentionAnswer | null;
	/** Such as "Ends at 15:42", while the time is one maxd takes. */
	readonly ends: string | null;
	/** Why the time can't be used, while it can't. */
	readonly error: string | null;
	/** The confirm button, such as "Allow for 1 h", or null while it can't confirm. */
	readonly confirm: string | null;
};

/** The sheet for `draft` at `now`. */
export const timeLimitShown = (draft: TimeLimitDraft, now: Timestamp): TimeLimitShown => {
	const parsed = timeLimitFrom(draft);
	const preset = presetOf(draft);
	const picks = TIME_LIMIT_PRESETS.map((minutes) => ({
		minutes,
		label: durationLabel(minutes),
		picked: minutes === preset,
	}));
	if ("error" in parsed) {
		return { picks, answer: null, ends: null, error: parsed.error, confirm: null };
	}
	return {
		picks,
		answer: timeLimitAnswer(parsed.ok),
		ends: endsAtLine(parsed.ok, now),
		error: null,
		confirm: allowForLabel(parsed.ok),
	};
};
