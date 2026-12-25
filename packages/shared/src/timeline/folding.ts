// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The folds of one open timeline, as the desktop and the phone both show
// them: which ones you opened, and when a turn that just ended may fold.
// Nothing folds under your eyes: a turn that ends while you're further up,
// or with a step of it open, stays as it is until you're back at the end. A
// jump to something in a fold opens it first. All of it lasts as long as
// the timeline, so a pane you hide and show again finds it as you left it.
//
// The rows are worked out again only when an item comes or goes, or when one
// that could still change a fold did. Text streaming in costs a comparison.

import { useCallback } from "react";
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";

import type { ItemId, TimelineItem } from "../bindings";
import { keptValue } from "../agent-view/kept";
import { perSource } from "../lib/per-source";
import type { TimelineState } from "./apply";
import {
	type FoldedRows,
	foldedRows,
	type FoldedTurn,
	foldTurn,
	type StepsShown,
	unfolded,
} from "./folds";
import type { TimelineStore } from "./store";
import { turnsOf } from "./turns";

/** The folds you opened, by their turns' keys. New each time a fold may change. */
type Opened = { readonly keys: ReadonlySet<string> };

/** What the rows depend on besides the timeline. */
type How = {
	readonly shown: StepsShown;
	/**
	 * Whether the agent rests, so its last turn is over. Some CLIs never say
	 * so in the timeline.
	 */
	readonly resting: boolean;
	readonly opened: Opened;
};

/** The folds of one timeline. */
export type Folding = {
	readonly opened: StoreApi<Opened>;
	/** The rows to show. The same object until they change. */
	readonly read: (state: TimelineState, how: How) => FoldedRows;
	/** Opens or closes a fold. */
	readonly toggle: (key: string) => void;
	/** Opens the fold an item is in, and says whether there was one to open. */
	readonly openFor: (item: ItemId) => boolean;
	/**
	 * Says how to tell that you're further up, or at something in one of a
	 * turn's `steps`. Asked as the turn ends.
	 */
	readonly watchUse: (used: (steps: ReadonlySet<ItemId>) => boolean) => void;
	/** Says you're at the end again, so the turns that waited for it fold. */
	readonly settle: () => void;
};

/** The last answer, and what it was for. */
type Answer = {
	readonly how: How;
	readonly from: TimelineState["rows"];
	/** The items that could still change it. */
	readonly watched: readonly TimelineItem[];
	readonly turns: ReadonlyMap<string, FoldedTurn>;
	/** The newest turn's key while it goes on, or while it shows where you stopped it. */
	readonly current: string | null;
	readonly result: FoldedRows;
};

const createFolding = (): Folding => {
	const opened = createStore<Opened>(() => ({ keys: new Set() }));
	// The turns that ended while you read further up.
	const held = new Set<string>();
	let used: (steps: ReadonlySet<ItemId>) => boolean = () => false;
	let last: Answer | null = null;

	const stillGood = (answer: Answer, state: TimelineState, how: How): boolean =>
		answer.from === state.rows &&
		answer.how.shown === how.shown &&
		answer.how.resting === how.resting &&
		answer.how.opened === how.opened &&
		answer.watched.every((item) => state.items.get(item.id) === item);

	// Both apps keep whether you opened a step under its item's ID.
	const inUse = ({ hidden }: FoldedTurn): boolean =>
		used(hidden) || [...hidden].some((id) => keptValue(`open:${id}`, false));

	const answer = (state: TimelineState, how: How, shown: Exclude<StepsShown, "all">): Answer => {
		const watched: TimelineItem[] = [];
		const folded = new Map<string, FoldedTurn>();
		const turns = turnsOf(state);
		const newest = turns.filter((turn) => turn.begun).at(-1) ?? turns.at(-1);
		let current: string | null = null;
		for (const turn of turns) {
			if (turn.scattered) continue;
			if (turn === newest) {
				// The agent starts on your next message a moment before that's
				// here, which is no reason to show the steps again.
				const before = last?.turns.get(turn.key);
				const same = before?.turn.rows.length === turn.rows.length;
				// One you stopped shows where it stopped until the next one starts.
				if (turn.stopped || (!turn.ended && !how.resting && !same)) {
					current = turn.key;
					continue;
				}
			}
			if (held.has(turn.key)) continue;
			const fold = foldTurn(state, turn, shown, (item) => watched.push(item));
			if (!fold) continue;
			if (last?.current === turn.key && inUse(fold)) held.add(turn.key);
			else folded.set(turn.key, fold);
		}
		return {
			how,
			from: state.rows,
			watched,
			turns: folded,
			current,
			result: foldedRows(state, folded.values(), how.opened.keys),
		};
	};

	const plain = (state: TimelineState, how: How): Answer => ({
		how,
		from: state.rows,
		watched: [],
		turns: new Map(),
		current: null,
		result: unfolded(state.rows),
	});

	const toggle = (key: string) =>
		opened.setState(({ keys }) => {
			const next = new Set(keys);
			if (!next.delete(key)) next.add(key);
			return { keys: next };
		});

	return {
		opened,
		read: (state, how) => {
			if (!last || !stillGood(last, state, how))
				last = how.shown === "all" ? plain(state, how) : answer(state, how, how.shown);
			return last.result;
		},
		toggle,
		openFor: (item) => {
			for (const [key, turn] of last?.turns ?? []) {
				if (!turn.hidden.has(item) || opened.getState().keys.has(key)) continue;
				toggle(key);
				return true;
			}
			return false;
		},
		watchUse: (next) => {
			used = next;
		},
		settle: () => {
			if (held.size === 0) return;
			held.clear();
			opened.setState(({ keys }) => ({ keys }));
		},
	};
};

/** The folds of a timeline, the same ones each time. */
export const foldingOf = perSource<TimelineStore, Folding>(createFolding);

/** The timeline's rows with its finished turns folded as `shown` says, and the folds. */
export const useFolding = (
	store: TimelineStore,
	shown: StepsShown,
	resting: boolean
): { readonly folded: FoldedRows; readonly folding: Folding } => {
	const folding = foldingOf(store);
	const opened = useStore(folding.opened);
	const folded = useStore(
		store,
		useCallback(
			(state) => folding.read(state, { shown, resting, opened }),
			[folding, shown, resting, opened]
		)
	);
	return { folded, folding };
};
