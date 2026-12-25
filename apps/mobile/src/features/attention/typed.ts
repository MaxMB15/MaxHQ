// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What you ticked and typed on a prompt's card and haven't sent, by request.
// The card in the list and the one on the agent's own screen share it, and
// it outlives both, and the app too, which iOS ends when it likes. What you
// type for a secret never comes here: the card holds that itself.

import { createStore, type StoreApi } from "zustand/vanilla";

import type { Choice } from "@maxhq/shared/agent-view/answer";
import type { AttentionId } from "@maxhq/shared/bindings";
import { type DraftStorage, SAVED_FOR_MS } from "@maxhq/shared/composer/saved-drafts";

export type Typed = {
	/** The reason for a no, or the answer in your own words. */
	readonly text: string;
	/** What an action asks you for, such as an address. */
	readonly value: string;
	/** The note that goes with Done. */
	readonly note: string;
	/** What you picked and typed for each question, by its ID. */
	readonly choices: Readonly<Record<string, Choice>>;
};

/** Nothing typed yet. */
export const NOTHING: Typed = { text: "", value: "", note: "", choices: {} };

type Held = Typed & { readonly at: number };
type Stored = Readonly<Record<AttentionId, Held>>;

/** The most requests kept, the last ones you typed for. */
export const MAX_TYPED = 50;

export type TypedAnswers = {
	readonly store: StoreApi<Stored>;
	/** Adds to what you typed for a request. A choice goes beside those for its other questions. */
	readonly type: (request: AttentionId, more: Partial<Typed>) => void;
	/** Forgets a request, once it's answered. */
	readonly drop: (request: AttentionId) => void;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const isChoice = (value: unknown): boolean =>
	isRecord(value) &&
	typeof value.other === "string" &&
	Array.isArray(value.values) &&
	value.values.every((one) => typeof one === "string");

const isHeld = (value: unknown): value is Held =>
	isRecord(value) &&
	typeof value.at === "number" &&
	[value.text, value.value, value.note].every((one) => typeof one === "string") &&
	isRecord(value.choices) &&
	Object.values(value.choices).every(isChoice);

const isBlank = ({ text, value, note, choices }: Typed): boolean =>
	text + value + note === "" &&
	Object.values(choices).every((choice) => choice.values.length === 0 && choice.other === "");

/** What `storage` holds of the last 30 days. A garbled store, or an entry that isn't one, reads as none. */
const read = (storage: DraftStorage, now: number): Stored => {
	try {
		const value: unknown = JSON.parse(storage.read() ?? "null");
		if (!isRecord(value)) return {};
		return Object.fromEntries(
			Object.entries(value).filter(
				(entry): entry is [AttentionId, Held] =>
					isHeld(entry[1]) && now - entry[1].at < SAVED_FOR_MS
			)
		);
	} catch {
		return {};
	}
};

/** What you typed, kept in `storage`. */
export const createTypedAnswers = (storage: DraftStorage, now = Date.now): TypedAnswers => {
	const store = createStore<Stored>(() => read(storage, now()));
	const write = (next: Stored) => {
		store.setState(next, true);
		storage.write(JSON.stringify(next));
	};
	const without = (request: AttentionId) =>
		Object.entries(store.getState()).filter(([id]) => id !== request);
	return {
		store,
		type: (request, more) => {
			const was: Typed = store.getState()[request] ?? NOTHING;
			const next = { ...was, ...more, choices: { ...was.choices, ...more.choices } };
			const added = isBlank(next) ? [] : [[request, { ...next, at: now() }] as const];
			write(Object.fromEntries([...without(request), ...added].slice(-MAX_TYPED)));
		},
		drop: (request) => {
			if (request in store.getState()) write(Object.fromEntries(without(request)));
		},
	};
};
