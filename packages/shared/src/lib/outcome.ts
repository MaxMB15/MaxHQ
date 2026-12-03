// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Saying for a moment how something done on a tap went, such as a copy or a
// save. A failure stays longer, since it may ask you to do it another way.

import { useEffect, useState } from "react";

/** How the last try went, until it's forgotten a moment later. */
export type Outcome =
	| { readonly state: "idle" }
	| { readonly state: "done" }
	| { readonly state: "failed"; readonly reason: string };

const SHOWN_MS = { done: 1500, failed: 3000 } as const;

/** The words of an error something threw. */
export const reasonOf = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

/**
 * How the last try went, and the function that tries `act`. An act that
 * resolves to false was called off, as when a save dialog is closed, and
 * says nothing. A failure goes to the console after `warning`.
 */
export const useOutcome = (warning: string): [Outcome, (act: () => Promise<unknown>) => void] => {
	// A new object on every try, so a second one starts the wait again.
	const [shown, setShown] = useState<Outcome>({ state: "idle" });

	useEffect(() => {
		if (shown.state === "idle") return;
		const timer = setTimeout(() => setShown({ state: "idle" }), SHOWN_MS[shown.state]);
		return () => clearTimeout(timer);
	}, [shown]);

	const run = (act: () => Promise<unknown>) => {
		const failed = (error: unknown) => {
			console.warn(warning, error);
			setShown({ state: "failed", reason: reasonOf(error) });
		};
		try {
			act().then((result) => {
				if (result !== false) setShown({ state: "done" });
			}, failed);
		} catch (error) {
			failed(error);
		}
	};

	return [shown, run];
};
