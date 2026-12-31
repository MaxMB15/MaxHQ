// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Counting how many people use MaxHQ, for those who say yes. The core sends
// the one message a day and refuses to without a yes, whatever is asked of
// it here. This decides when the question comes, asks the core to count as
// the app comes to the front, and holds the words both apps use. The site's
// Privacy page says the same in full, so a change here needs one there.
//
// The question comes once a turn finished while the app was open, so never
// on someone's first screen, and only while nothing waits on them. Each app
// adds what else has the floor there, such as another dialog. Nothing here
// runs on a timer.

import { useState } from "react";
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";

import type { Agent, AgentId, Counting } from "../bindings";
import type { Ask, Result } from "../data/request-source";
import type { DataSource, Unsubscribe } from "../data/source";
import { formatDate, t } from "../i18n";
import { perSource } from "../lib/per-source";
import { isResting, isWorking } from "../status/activity";
import { type InboxNotices, showFailure } from "../ui/inbox-notice";
import { useViewKept } from "../view/hooks";
import type { ViewState } from "../view/replica";
import { needsYou } from "../view/select";
import type { ViewStore } from "../view/store";

/** The page that says what's counted and how, in full. */
export const PRIVACY_URL = "https://maxmb15.github.io/MaxHQ/privacy/";

/** Counting's calls of a data source. */
export type CountingCalls = {
	/** Where counting stands. */
	readonly counting: () => Promise<Result<Counting>>;
	/** Saves your answer. */
	readonly allowCounting: (allowed: boolean) => Promise<Result<Counting>>;
	/** Counts today, if you allowed it and it hasn't been. */
	readonly countToday: () => Promise<Result<Counting>>;
};

/** Counting's calls, each one request over `ask`. */
export const countingCalls = (ask: Ask): CountingCalls => ({
	counting: () => ask({ kind: "counting" }),
	allowCounting: (allowed) => ask({ kind: "allow_counting", allowed }),
	countToday: () => ask({ kind: "count_today" }),
});

type CountingState = {
	/** Where counting stands, or null until the core said. */
	readonly counting: Counting | null;
	/** Whether a turn finished while the app was open. */
	readonly finished: boolean;
};

type Services = { readonly source: DataSource; readonly view: ViewStore };

const storeOf = perSource<DataSource, StoreApi<CountingState>>(() =>
	createStore(() => ({ counting: null, finished: false }))
);

const take = (source: DataSource, result: Result<Counting>): void => {
	if (result.status === "ok") storeOf(source).setState({ counting: result.data });
};

const DAY_MS = 86_400_000;

/** Whether today, in UTC as the counter's days are, still has a message to send. */
export const dueToday = ({ allowed, off, last }: Counting, now: number): boolean =>
	allowed === true &&
	off === null &&
	(last === null || Math.floor(last.at / DAY_MS) !== Math.floor(now / DAY_MS));

// Reads where counting stands, which another window may have changed, and
// has today counted if that's still to do.
const lookAgain = async (source: DataSource): Promise<void> => {
	const now = await source.counting();
	take(source, now);
	if (now.status === "ok" && dueToday(now.data, Date.now()))
		take(source, await source.countToday());
};

const quietly = (work: Promise<void>): void =>
	void work.catch((error: unknown) => console.warn("couldn't look at counting", error));

/** Whether one of MaxHQ's own agents went from working to resting between two views. */
export const turnFinished = (
	before: ReadonlyMap<AgentId, Agent>,
	now: ReadonlyMap<AgentId, Agent>
): boolean => {
	for (const [id, agent] of now) {
		const was = before.get(id);
		if (
			was !== undefined &&
			was !== agent &&
			agent.control === "held" &&
			agent.parent === null &&
			isWorking(was.activity) &&
			!isWorking(agent.activity) &&
			isResting(agent.activity)
		)
			return true;
	}
	return false;
};

/**
 * Looks at counting each time the app comes to the front, and notes the
 * first turn that finishes while the question is still open. `onFront`
 * calls back at once when the app is in front already, and never for one
 * the system started in the background, since nobody uses that.
 */
export const watchCounting = (
	{ source, view }: Services,
	onFront: (look: () => void) => Unsubscribe
): Unsubscribe => {
	const store = storeOf(source);
	let stopTurns: Unsubscribe | null = null;
	const endTurns = () => {
		stopTurns?.();
		stopTurns = null;
	};
	const followTurns = () => {
		let agents = view.getState().view.tables.agent;
		return view.subscribe(({ view: { tables } }) => {
			if (tables.agent === agents) return;
			const finished = turnFinished(agents, tables.agent);
			agents = tables.agent;
			if (finished) store.setState({ finished: true });
		});
	};
	const fit = ({ counting, finished }: CountingState) => {
		const open = counting?.allowed === null && counting.off === null && !finished;
		if (!open) endTurns();
		else stopTurns ??= followTurns();
	};
	const stopStore = store.subscribe(fit);
	fit(store.getState());
	const stopFront = onFront(() => quietly(lookAgain(source)));
	return () => {
		stopFront();
		stopStore();
		endTurns();
	};
};

/**
 * Saves your answer, and tells `notices` when it couldn't. After a yes,
 * today counts at once, without anything waiting for it.
 */
export const answerCounting = async (
	source: DataSource,
	notices: InboxNotices,
	allowed: boolean
): Promise<void> => {
	try {
		const saved = await source.allowCounting(allowed);
		if (saved.status === "ok") {
			take(source, saved);
			if (allowed) quietly(lookAgain(source));
			return;
		}
	} catch (error) {
		console.warn("couldn't save the answer to counting", error);
	}
	showFailure(notices, COUNTING_WORDS.failed);
};

const nothingWaits = (view: ViewState): boolean => needsYou(view).length === 0;

const unanswered = ({ counting, finished }: CountingState): boolean =>
	finished && counting?.allowed === null && counting.off === null;

/**
 * Whether it's time for the question: nobody answered it, a turn finished
 * while the app was open, and nothing waits on you.
 */
export const useCountingDue = ({ source, view }: Services): boolean => {
	const open = useStore(storeOf(source), unanswered);
	return useViewKept(view, (now) => open && nothingWaits(now), Object.is);
};

/**
 * Whether the question shows. It comes up once `ready`, which is when it's
 * due and nothing else has the floor, and stays until it's answered,
 * whatever happens under it.
 */
export const useAsksCounting = (source: DataSource, ready: boolean): boolean => {
	const open = useStore(storeOf(source), unanswered);
	const [shown, setShown] = useState(false);
	if (ready && !shown) setShown(true);
	return open && shown;
};

/** Where counting stands, or null until the core said. */
export const useCounting = (source: DataSource): Counting | null =>
	useStore(storeOf(source), (s) => s.counting);

/** What both apps say about counting. */
export const COUNTING_WORDS = {
	/** The heading in Settings. */
	get group() {
		return t("Privacy");
	},
	get question() {
		return t("Can we count you?");
	},
	/** What it's for, and what it isn't. */
	get promise() {
		return t(
			"MaxHQ never collects data about you. We'd only like to know how many people use it, so we can decide to put more time into making it better."
		);
	},
	get ifYes() {
		return t("If you say yes, it sends this at most once a day:");
	},
	/** All that a yes sends, one line each. */
	get sends(): readonly string[] {
		return [
			t("That someone used MaxHQ today"),
			t(
				"If that's their first time this week, this month or ever, and once if they're still here after 30 days"
			),
			t("The kind of device, such as a Mac or an iPhone"),
			t("MaxHQ's version"),
		];
	},
	get never() {
		return t(
			"There's no name or ID in it, nothing about how you use MaxHQ, and nothing about your code, prompts, projects, agents or accounts. We don't keep the IP address it came from. That means we can never identify you from it."
		);
	},
	get no() {
		return t("No, not now");
	},
	get yes() {
		return t("Yes, that's fine");
	},
	get change() {
		return t("You can change this in Settings.");
	},
	get setting() {
		return t("Count this device");
	},
	get about() {
		return t(
			"MaxHQ never collects data about you. The one thing it can tell us, and only after you say yes, is that someone used it: at most once a day, on what kind of device, in which version, and if it's their first time that week, that month, ever or since 30 days after that."
		);
	},
	get message() {
		return t("What a yes sends");
	},
	get last() {
		return t("Last sent");
	},
	get policy() {
		return t("Privacy policy");
	},
	get failed() {
		return t("Couldn't save your answer. Try again.");
	},
} as const;

/** The labels in Settings, as their keys, for the search and the guide. */
export const COUNTING_TERMS: readonly string[] = [
	"Privacy",
	"Count this device",
	"What a yes sends",
	"Last sent",
	"Privacy policy",
];

/** Why this copy never counts, or null when it can. */
export const whyOff = ({ off }: Counting): string | null => {
	if (off === null) return null;
	return off.kind === "build"
		? t("This copy of MaxHQ has nowhere to send a count, so it never does.")
		: t("{{name}} is set on this computer, so MaxHQ never counts here.", { name: off.name });
};

/** When the last message left, or that none did. */
export const lastSent = ({ last }: Counting): string =>
	last === null
		? t("Nothing has been sent from this device.")
		: formatDate(last.at, { dateStyle: "medium", timeStyle: "short" });
