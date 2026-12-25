// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The links to your devices while the app is off the screen. They close as
// it leaves, unless something you sent is still on its way: then they stay
// until it went, for as long as the phone lets the app run on, which is
// about half a minute on an iPhone. What didn't make it by then is cut, so
// it can say so, rather than go later when you no longer expect it.

import type { AppState } from "../data/native-source";

/** How long the links stay for something on its way. iOS stops the app soon after. */
export const AWAY_MS = 25_000;

/** What happens to something on its way while the app is off the screen. */
export type Cut = {
	/** Whether it ran out of time. */
	readonly happened: () => boolean;
	/** Resolves once it does. */
	readonly when: Promise<void>;
};

/** For something the phone never cuts off. */
export const NEVER_CUT: Cut = { happened: () => false, when: new Promise(() => undefined) };

type Held = { readonly left: () => void; readonly cut: () => void };

export type Links = {
	/** Has the core told through `tell`, until the returned call. */
	readonly follow: (tell: (state: AppState) => void) => () => void;
	/** The app came to the screen or left it. */
	readonly changed: (state: "active" | "background") => void;
	/** Lets the links close after work in the background, unless something else holds them. */
	readonly rest: (tell: (state: AppState) => void) => void;
	/** Keeps the links for something on its way, until `done`. `left` runs when the app leaves the screen meanwhile. */
	readonly hold: (left?: () => void) => { readonly cut: Cut; readonly done: () => void };
};

/** The rules on their own. The app has one of these, `links`. */
export const createLinks = (now: () => number = Date.now): Links => {
	const held = new Set<Held>();
	let tell: ((state: AppState) => void) | null = null;
	// Since when the app is off the screen with something on its way.
	let away: { readonly since: number; readonly timer: ReturnType<typeof setTimeout> } | null =
		null;

	const cutAll = () => {
		for (const each of [...held]) each.cut();
		held.clear();
	};
	const back = () => {
		if (away) clearTimeout(away.timer);
		away = null;
	};
	const close = () => {
		back();
		tell?.("background");
	};

	return {
		follow: (next) => {
			tell = next;
			return () => {
				if (tell === next) tell = null;
			};
		},
		changed: (state) => {
			if (state === "active") {
				// A phone that stopped the app stopped the timer with it.
				if (away && now() - away.since >= AWAY_MS) cutAll();
				back();
				tell?.("active");
				return;
			}
			if (held.size === 0) return close();
			if (away) return;
			tell?.("sending");
			away = {
				since: now(),
				timer: setTimeout(() => {
					cutAll();
					close();
				}, AWAY_MS),
			};
			for (const each of [...held]) each.left();
		},
		rest: (next) => {
			if (held.size === 0) next("background");
		},
		hold: (left = () => undefined) => {
			let over = false;
			let ended!: () => void;
			const when = new Promise<void>((resolve) => (ended = resolve));
			const mine: Held = {
				left,
				cut: () => {
					over = true;
					ended();
				},
			};
			held.add(mine);
			return {
				cut: { happened: () => over, when },
				done: () => {
					if (held.delete(mine) && held.size === 0 && away) close();
				},
			};
		},
	};
};

/** The app's links. */
export const links = createLinks();
