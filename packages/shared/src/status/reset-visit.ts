// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A visit to Claude's Usage page. The page tells the app nothing, so once
// you're back the devices check the plan's usage, and again a minute later
// in case the first came too early. Only a reading that shows a limit
// refilled says so.

import { createStore, type StoreApi } from "zustand/vanilla";

import type { AccountId, Usage } from "../bindings";
import type { DataSource } from "../data/source";
import type { ViewState } from "../view/replica";

import { type Refill, waitingAgents, wasRefilled } from "./claude-reset";

/** How long after the first check the second one goes. */
export const CHECK_AGAIN = 60_000;

/** How long after the second check its reading still counts. */
const SETTLES = 60_000;

/** The refills seen, for each login of the plan you visited the page for. */
export type Refills = { readonly refills: ReadonlyMap<AccountId, Refill> };

export type ResetVisits = {
	readonly store: StoreApi<Refills>;
	/** You opened the page for a plan signed in with `logins`. */
	readonly opened: (logins: readonly AccountId[]) => void;
	/** The app has the focus again. Checks the usage, the first time after each visit. */
	readonly returned: () => void;
};

export const resetVisits = ({
	source,
	view,
	now = Date.now,
}: {
	readonly source: Pick<DataSource, "refreshUsage">;
	readonly view: Pick<StoreApi<{ readonly view: ViewState }>, "getState" | "subscribe">;
	readonly now?: () => number;
}): ResetVisits => {
	const store = createStore<Refills>(() => ({ refills: new Map() }));
	const usageOf = (login: AccountId): Usage | null =>
		view.getState().view.tables.account.get(login)?.usage ?? null;

	/** The visit whose usage is watched, and what ends the watch. */
	let visit: { readonly check: () => void; readonly end: () => void } | null = null;

	const opened = (logins: readonly AccountId[]) => {
		visit?.end();
		const before = new Map(logins.map((login) => [login, usageOf(login)]));
		const waited = waitingAgents(view.getState().view, logins);
		let timer: ReturnType<typeof setTimeout> | undefined;
		let checked = false;
		const look = () => {
			if (!logins.some((login) => wasRefilled(before.get(login) ?? null, usageOf(login))))
				return;
			const refill = { at: now(), waited };
			store.setState((s) => ({
				refills: new Map([
					...s.refills,
					...logins.map((login) => [login, refill] as const),
				]),
			}));
			end();
		};
		const unwatch = view.subscribe(look);
		const refresh = () => {
			// A check that can't go out leaves it to the next reading.
			for (const login of logins) void source.refreshUsage(login).catch(() => {});
		};
		const end = () => {
			clearTimeout(timer);
			unwatch();
			if (visit === own) visit = null;
		};
		const own = {
			check: () => {
				if (checked) return;
				checked = true;
				refresh();
				timer = setTimeout(() => {
					refresh();
					timer = setTimeout(end, SETTLES);
				}, CHECK_AGAIN);
			},
			end,
		};
		visit = own;
	};
	return { store, opened, returned: () => visit?.check() };
};
