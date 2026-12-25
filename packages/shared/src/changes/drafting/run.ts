// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The Draft button of one form. A click writes, typing stops it, and undo
// brings back what you had typed. A second click writes it another way, and
// undo then still goes back to your own words, not to the draft before.

import { createStore, type StoreApi } from "zustand/vanilla";

import { t } from "../../i18n";

/** A draft on its way. It fails with the reason in words. */
export type DraftRun = { readonly text: Promise<string>; readonly stop: () => void };

export type DraftState = {
	readonly writing: boolean;
	/** Why the last one failed, or null. */
	readonly why: string | null;
	/** Whether undo has something to bring back. */
	readonly undoes: boolean;
};

export type Drafter = {
	readonly store: StoreApi<DraftState>;
	/**
	 * Writes a draft. `run` gets the one before it, to write another, or
	 * null, and how many there were.
	 */
	readonly start: (run: (before: string | null, again: number) => DraftRun) => void;
	/** Says you typed, which stops a draft that's being written. */
	readonly typed: () => void;
	/** Brings back what you'd typed. False when there's nothing to undo. */
	readonly undo: () => boolean;
	/**
	 * Says the form is about to be used, which stops a draft that's on its
	 * way. False when one landed only just now: the key was meant for the
	 * words that stood there, and nobody has read these.
	 */
	readonly use: () => boolean;
	/** Stops, with nothing more to come. */
	readonly dispose: () => void;
};

/** How long a draft has to stand before the form takes it, in milliseconds. */
export const UNREAD_MS = 700;

const IDLE: DraftState = { writing: false, why: null, undoes: false };

/** The field a form's drafts go in. */
export type DraftField = {
	readonly read: () => string;
	readonly write: (text: string) => void;
};

export const createDrafter = (
	{ read, write }: DraftField,
	now: () => number = Date.now
): Drafter => {
	const store = createStore<DraftState>(() => IDLE);
	let running: DraftRun | null = null;
	/** The draft in the field, and what it took the place of. */
	let last: { readonly wrote: string; readonly before: string; readonly again: number } | null =
		null;
	let landedAt = Number.NEGATIVE_INFINITY;

	const stop = () => {
		running?.stop();
		running = null;
	};
	const typed = () => {
		stop();
		store.setState({ writing: false, why: null, undoes: standing() !== null });
	};
	const standing = () => (last !== null && read() === last.wrote ? last : null);

	return {
		store,
		start: (run) => {
			stop();
			const old = standing();
			const before = old?.before ?? read();
			const again = old === null ? 0 : old.again + 1;
			const mine = run(old?.wrote ?? null, again);
			running = mine;
			store.setState({ writing: true, why: null });
			mine.text.then(
				(text) => {
					if (running !== mine) return;
					running = null;
					if (text === "")
						return store.setState({
							writing: false,
							why: t(
								"The model wrote nothing useful. Try again, or write it yourself."
							),
						});
					last = { wrote: text, before, again };
					write(text);
					landedAt = now();
					store.setState({ writing: false, undoes: true });
				},
				(error: unknown) => {
					if (running !== mine) return;
					running = null;
					const why = error instanceof Error ? error.message : String(error);
					store.setState({ writing: false, why });
				}
			);
		},
		typed,
		undo: () => {
			const old = standing();
			if (old === null) return false;
			// Another one may be on its way.
			stop();
			last = null;
			write(old.before);
			store.setState(IDLE);
			return true;
		},
		use: () => {
			if (running !== null) typed();
			return standing() === null || now() - landedAt >= UNREAD_MS;
		},
		dispose: () => {
			stop();
			last = null;
			store.setState(IDLE);
		},
	};
};
