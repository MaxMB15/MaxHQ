// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// One pick from the paperclip, for one box: an agent's or the dispatcher's.
// What you picked can take a while to come after the picker closed, such as
// a video that's only in iCloud, so the box says so and you can stop
// waiting for it. The pick belongs to the box's files and not to its
// screen, so it still arrives once you leave the agent and come back.

import { createStore, type StoreApi } from "zustand/vanilla";

import type { Staging } from "@maxhq/shared/composer/staging";

import type { Picked } from "./attach";

/**
 * How long after the picker opens the box says it's getting something
 * ready. The picker covers it by then, so the box doesn't move under a
 * picker that's still sliding in.
 */
const SAYS_AFTER = 1000;

export type PickingState = {
	/** Whether the picker is open or what you picked is still on its way. */
	readonly going: boolean;
	/** Whether to say so. */
	readonly shown: boolean;
	/** Starts a pick, unless one is going. */
	readonly start: (pick: () => Promise<Picked>) => void;
	/** Stops waiting. The copies of what still comes are deleted. */
	readonly stop: () => void;
	/**
	 * Hands what comes to `taker`, starting with what came while the box
	 * had no screen to take it. Returns the way to stop.
	 */
	readonly into: (taker: (picked: Picked) => void) => () => void;
};

export type Picking = StoreApi<PickingState>;

const discardAll = (picked: Picked) => {
	if ("files" in picked) for (const file of picked.files) file.discard?.();
};

/** The picks of one box. */
export const createPicking = (): Picking =>
	createStore<PickingState>()((set, get) => {
		// Tells the pick under way from one you stopped waiting for.
		let current = 0;
		let timer: ReturnType<typeof setTimeout> | undefined;
		let taker: ((picked: Picked) => void) | null = null;
		let held: Picked | null = null;
		const end = () => {
			current += 1;
			clearTimeout(timer);
			set({ going: false, shown: false });
		};
		return {
			going: false,
			shown: false,
			start: (pick) => {
				if (get().going) return;
				const mine = (current += 1);
				set({ going: true });
				timer = setTimeout(() => set({ shown: true }), SAYS_AFTER);
				void pick().then((picked) => {
					if (mine !== current) {
						discardAll(picked);
						return;
					}
					end();
					if (taker) taker(picked);
					else held = picked;
				});
			},
			stop: () => {
				if (held) discardAll(held);
				held = null;
				end();
			},
			into: (next) => {
				taker = next;
				const waiting = held;
				held = null;
				if (waiting) next(waiting);
				return () => {
					if (taker === next) taker = null;
				};
			},
		};
	});

const picks = new WeakMap<Staging, Picking>();

/** The picks of the box that holds `staging`, made the first time they're asked for. */
export const pickingOf = (staging: Staging): Picking => {
	let mine = picks.get(staging);
	if (!mine) {
		mine = createPicking();
		picks.set(staging, mine);
	}
	return mine;
};
