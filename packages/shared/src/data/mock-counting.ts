// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Counting in the sample data and in tests. A copy that shows samples has
// nowhere to send a count, so by default nothing asks. Given a state to
// start in, it keeps your answer and shows today's message as sent, and
// still sends nothing.

import type { Counting } from "../bindings";
import { type CountingCalls, dueToday } from "../counting/counting";

/** Counting on a copy that can't: nobody asked, nothing sent. */
export const NO_COUNTING: Counting = {
	allowed: null,
	off: { kind: "build" },
	last: null,
	message:
		'{"system":"mac","version":"1.2.0","week":true,"month":true,"first":true,"stayed":false}',
};

/** Counting's calls, from `start` on. */
export const mockCounting = (now: () => number, start: Counting = NO_COUNTING): CountingCalls => {
	let at = start;
	const answer = async () => ({ status: "ok" as const, data: at });
	return {
		counting: answer,
		allowCounting: (allowed) => {
			at = { ...at, allowed };
			return answer();
		},
		countToday: () => {
			if (dueToday(at, now())) at = { ...at, last: { at: now(), message: at.message } };
			return answer();
		},
	};
};
