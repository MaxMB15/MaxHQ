// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The number on the app's icon: the agents that need you, as you choose
// what counts, and those with an update you haven't opened. An agent that
// waits on its own work never counts, but one that works on while an action
// it asked of you waits does, as Needs you shows it, until you put the
// action off. An agent counts once, for the first reason that fits it,
// while it's in the inbox: not settled, not snoozed, not cleared from the
// bell since it began to count and not in a hidden project. Only lead
// agents count, as only they alert, since a sub-agent's prompt shows on its
// lead too. A prompt that is an error counts as a failure, as its
// notification does. Each runaway process counts too, like its row in the
// bell, until it ends or someone clears it on any device, and so does each
// run that waits for your review, until it's reviewed, and each disk that's
// nearly full, until there's room. What counts of an agent you turned down,
// that another agent started as quiet, or that runs outside your projects is
// the device's to say, by the same rules its notifications follow.

import type { StoreApi } from "zustand/vanilla";

import { isPutOff, openActions } from "../actions/actions";
import { openRunaways } from "../agent-limits/usage";
import { fullDisks } from "../notices/low-disk";
import { openRunGates } from "../run-gates/gates";
import type { Agent, AttentionEvent, Timestamp } from "../bindings";
import { t } from "../i18n";
import { countsFor } from "../notices/quiet";

import { inboxOf, isCleared, isSnoozed } from "./inbox";
import { all, type ViewState } from "./replica";
import { hiddenProjects } from "./select";
import type { ViewStore } from "./store";

/** Why an agent counts on the badge. */
export type BadgeReason = "waiting" | "finished" | "update" | "failed";

/** The reasons, in the order settings shows them. */
export const BADGE_REASONS: readonly BadgeReason[] = ["waiting", "finished", "update", "failed"];

/** What settings says of each reason. */
export const BADGE_REASON_TEXT: Record<
	BadgeReason,
	{ readonly label: string; readonly detail: string }
> = {
	waiting: {
		get label() {
			return t("Waiting on you");
		},
		get detail() {
			return t("A permission, a question or a consent card");
		},
	},
	finished: {
		get label() {
			return t("Finished");
		},
		get detail() {
			return t("A turn ended and you haven't opened it");
		},
	},
	update: {
		get label() {
			return t("Updates");
		},
		get detail() {
			return t("An agent asks you to look while it keeps working");
		},
	},
	failed: {
		get label() {
			return t("Failed or stopped with an error");
		},
		get detail() {
			return t("The CLI exited, or a prompt reports an error");
		},
	},
};

/** What the badge shows. */
export type BadgePrefs = {
	/** Whether the icon shows a badge at all. */
	readonly show: boolean;
	/** What counts, in settings order. */
	readonly counts: readonly BadgeReason[];
};

/** The badge shows, and every reason counts. */
export const DEFAULT_BADGE_PREFS: BadgePrefs = { show: true, counts: BADGE_REASONS };

// Bump when the saved shape changes, so old settings read as the defaults.
// Version 1 knew no updates, which count for it as they do by default.
const VERSION = 2;

/** The settings as kept, with a version. */
export const writeBadgePrefs = (prefs: BadgePrefs): string =>
	JSON.stringify({ version: VERSION, show: prefs.show, counts: prefs.counts });

/** Reads kept settings, defaulting each part that doesn't check out. */
export const readBadgePrefs = (raw: string | null): BadgePrefs => {
	if (raw === null) return DEFAULT_BADGE_PREFS;
	let saved: unknown;
	try {
		saved = JSON.parse(raw);
	} catch {
		return DEFAULT_BADGE_PREFS;
	}
	if (typeof saved !== "object" || saved === null) return DEFAULT_BADGE_PREFS;
	const { version, show, counts } = saved as Record<string, unknown>;
	if (version !== VERSION && version !== 1) return DEFAULT_BADGE_PREFS;
	const known: readonly unknown[] | null = Array.isArray(counts)
		? version === 1
			? [...counts, "update"]
			: counts
		: null;
	return {
		show: typeof show === "boolean" ? show : DEFAULT_BADGE_PREFS.show,
		counts: known
			? BADGE_REASONS.filter((reason) => known.includes(reason))
			: DEFAULT_BADGE_PREFS.counts,
	};
};

/** The reasons with one switched, in settings order. */
export const switchReason = (
	counts: readonly BadgeReason[],
	reason: BadgeReason,
	on: boolean
): BadgeReason[] => BADGE_REASONS.filter((each) => (each === reason ? on : counts.includes(each)));

/**
 * The actions an agent asked of you that you haven't put off, the oldest
 * first: what Needs you shows for it, whether or not it works meanwhile.
 */
export const toDoOf = (view: ViewState, agent: Agent, now: Timestamp): AttentionEvent[] =>
	openActions(view, agent.id).filter((event) => !isPutOff(event, now));

/**
 * Whether an agent needs you now: it waits on your answer, or an action it
 * asked of you waits, though it may work on meanwhile. Every count of what
 * needs you reads this, so the badge, the bell and the phone agree.
 */
export const needsYouNow = (view: ViewState, agent: Agent, now: Timestamp): boolean =>
	agent.activity.state === "needs_input" || toDoOf(view, agent, now).length > 0;

/**
 * Why the agent would count, before the settings and its inbox have a say.
 * An agent at work counts as waiting while an action it asked of you waits,
 * as an optional one's agent goes on meanwhile. An update counts only when
 * nothing else does, until you open the agent.
 */
export const badgeReason = (
	view: ViewState,
	agent: Agent,
	now: Timestamp = Date.now()
): BadgeReason | null => {
	const { activity } = agent;
	switch (activity.state) {
		case "needs_input":
			return view.tables.attention.get(activity.attention)?.kind === "error"
				? "failed"
				: "waiting";
		case "done_unread":
			return "finished";
		case "error":
			return "failed";
		default:
			if (toDoOf(view, agent, now).length > 0) return "waiting";
			return agent.update ? "update" : null;
	}
};

/**
 * When the agent began to count: its prompt's time, its oldest action's
 * while it works on, its update's, or its last activity. All are on its
 * device's clock, which a clear compares with.
 */
const badgeSince = (
	view: ViewState,
	agent: Agent,
	reason: BadgeReason,
	toDo: readonly AttentionEvent[]
): Timestamp => {
	const { activity } = agent;
	if (reason === "update" && agent.update) return agent.update.at;
	const asked =
		activity.state === "needs_input"
			? view.tables.attention.get(activity.attention)?.created_at
			: reason === "waiting"
				? toDo[0]?.created_at
				: undefined;
	return asked ?? agent.last_activity_at;
};

/** One agent that counts on the badge. */
export type BadgeItem = {
	/** The agent. */
	readonly agent: Agent;
	/** The first reason it counts for. */
	readonly reason: BadgeReason;
	/** When it started to count: its prompt's time, or its last activity. */
	readonly since: Timestamp;
	/** Whether you cleared it from the bell since, so it no longer counts. */
	readonly cleared: boolean;
	/** The actions it asked of you that you haven't put off, the oldest first. */
	readonly toDo: readonly AttentionEvent[];
};

/**
 * Tells of each agent whether it can count now: it leads, and it's in the
 * inbox, not settled, snoozed or in a hidden project.
 */
export const countsCheck = (view: ViewState, now: Timestamp): ((agent: Agent) => boolean) => {
	const hidden = hiddenProjects(view);
	return (agent) => {
		if (agent.parent !== null) return false;
		const inbox = inboxOf(agent);
		if (inbox.settled !== null || isSnoozed(inbox, now)) return false;
		const project = view.tables.workspace.get(agent.workspace)?.project;
		return !project || !hidden.has(project);
	};
};

/**
 * Every agent that would count for one of `counts`, the newest first, with
 * the ones you cleared from the bell, which still want you in the agent.
 */
export const wantingItems = (
	view: ViewState,
	now: Timestamp,
	counts: readonly BadgeReason[]
): BadgeItem[] => {
	if (counts.length === 0) return [];
	const counting = countsCheck(view, now);
	const items: BadgeItem[] = [];
	for (const agent of all(view, "agent")) {
		if (!counting(agent)) continue;
		const reason = badgeReason(view, agent, now);
		if (reason === null || !counts.includes(reason) || !countsFor(agent, reason)) continue;
		const toDo = toDoOf(view, agent, now);
		const since = badgeSince(view, agent, reason, toDo);
		const cleared = isCleared(inboxOf(agent), since);
		items.push({ agent, reason, since, cleared, toDo });
	}
	return items.sort((a, b) => b.since - a.since || a.agent.id.localeCompare(b.agent.id));
};

/**
 * Every agent that counts for one of `counts`, the newest first. The badge
 * and the bell's Now list both read this, so they always agree.
 */
export const badgeItems = (
	view: ViewState,
	now: Timestamp,
	counts: readonly BadgeReason[]
): BadgeItem[] => wantingItems(view, now, counts).filter((item) => !item.cleared);

/**
 * How many rows the bell's Now list has, the agents that count, the
 * runaways nobody cleared, the runs that wait for your review and the disks
 * that are nearly full, or 0 when the badge is off.
 */
export const badgeCount = (view: ViewState, now: Timestamp, prefs: BadgePrefs): number =>
	prefs.show
		? badgeItems(view, now, prefs.counts).length +
			openRunaways(view).length +
			openRunGates(view).length +
			fullDisks(view).length
		: 0;

/** How often the count looks again with no change, for a snooze that ran out. */
export const BADGE_RECHECK_MS = 60_000;

/**
 * Keeps the badge current: `set` hears the count at once, then each time
 * it changes, as the view or the settings change or a snooze runs out. It
 * reads the stores rather than waiting on a render, so a hidden window
 * keeps it current. Returns a function that stops.
 */
export const watchBadge = ({
	view,
	prefs,
	set,
	now = Date.now,
}: {
	view: ViewStore;
	prefs: StoreApi<BadgePrefs>;
	set: (count: number) => void;
	now?: () => Timestamp;
}): (() => void) => {
	let shown: number | null = null;
	const check = () => {
		const count = badgeCount(view.getState().view, now(), prefs.getState());
		if (count === shown) return;
		shown = count;
		set(count);
	};
	check();
	const stopView = view.subscribe(check);
	const stopPrefs = prefs.subscribe(check);
	const timer = setInterval(check, BADGE_RECHECK_MS);
	return () => {
		stopView();
		stopPrefs();
		clearInterval(timer);
	};
};
