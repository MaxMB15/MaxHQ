// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The number on the app's icon: the agents that need you, as you choose
// what counts, and those with an update you haven't opened. An agent that
// waits on its own work never counts, but one that works on while an action
// it asked of you waits does, as Needs you shows it, until you put the
// action off. An agent counts once, for the first reason that fits it,
// while it's in the inbox: not settled, not snoozed and not in a hidden
// project. What you dismissed doesn't count, but what the agent asks next
// does. Only lead agents count, as only they alert, since a sub-agent's
// prompt shows on its lead too. A prompt that is an error counts as a
// failure, as its notification does. Each runaway process counts too, like
// its row in the bell, until it ends or someone clears it on any device, and
// so does each run that waits for your review, until it's reviewed or
// dismissed, and each disk that's nearly full, until there's room. What
// counts of an agent you turned down,
// that another agent started as quiet, or that runs outside your projects is
// the device's to say, by the same rules its notifications follow.

import type { StoreApi } from "zustand/vanilla";

import { isAction, isPutOff, openActions } from "../actions/actions";
import { openRunaways } from "../agent-limits/usage";
import { fullDisks } from "../notices/low-disk";
import { openRunGates } from "../run-gates/gates";
import type { Agent, AttentionEvent, Timestamp } from "../bindings";
import { t } from "../i18n";
import { countsFor } from "../notices/quiet";

import { inboxOf, isDismissed, isSnoozed } from "./inbox";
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

/** One thing an agent wants of you. */
type Want = {
	readonly reason: BadgeReason;
	/**
	 * When it began: its prompt's time, its oldest action's, its update's, or
	 * its last activity. All are on its device's clock, which a clear
	 * compares with.
	 */
	readonly since: Timestamp;
	/** The prompt or the action it's about, when the view has one. */
	readonly attention?: AttentionEvent | undefined;
	/** Whether you dismissed it, so it no longer counts. */
	readonly cleared: boolean;
};

/**
 * All an agent wants of you now, what counts first at the front: the state
 * it's in, then the actions it asked of you, though it may work on
 * meanwhile, then an update you haven't opened. The settings have no say
 * here, and `toDo` is what `toDoOf` gives.
 */
const wantsOf = (view: ViewState, agent: Agent, toDo: readonly AttentionEvent[]): Want[] => {
	const { activity, last_activity_at, update } = agent;
	const want = (reason: BadgeReason, since: Timestamp, attention?: AttentionEvent): Want => ({
		reason,
		since,
		attention,
		cleared: isDismissed(view, agent, since),
	});
	const wants: Want[] = [];
	if (activity.state === "needs_input") {
		const asked = view.tables.attention.get(activity.attention);
		const reason = asked?.kind === "error" ? "failed" : "waiting";
		wants.push(want(reason, asked?.created_at ?? last_activity_at, asked));
	}
	if (activity.state === "done_unread") wants.push(want("finished", last_activity_at));
	if (activity.state === "error") wants.push(want("failed", last_activity_at));
	for (const event of toDo) wants.push(want("waiting", event.created_at, event));
	if (update) wants.push(want("update", update.at));
	return wants;
};

/**
 * Whether an agent needs you now: it waits on your answer, or an action it
 * asked of you waits, though it may work on meanwhile, and you haven't
 * dismissed it. Every count of what needs you reads this, so the badge, the
 * bell and the phone agree.
 */
export const needsYouNow = (view: ViewState, agent: Agent, now: Timestamp): boolean =>
	wantsOf(view, agent, toDoOf(view, agent, now)).some(
		({ cleared, reason, attention }) =>
			!cleared && (reason === "waiting" || attention !== undefined)
	);

/** Whether an agent waits on you with nothing but what you dismissed. */
export const waitsQuietly = (view: ViewState, agent: Agent, now: Timestamp): boolean =>
	dismissibleOf(view, agent, now)?.cleared === true;

/**
 * What an agent waits on you with that a Dismiss takes out of the bell, or
 * that one took out before, or null when it waits on nothing. `through` is
 * what to clear, up to its newest action's time.
 */
export const dismissibleOf = (
	view: ViewState,
	agent: Agent,
	now: Timestamp
): { readonly through: Timestamp; readonly cleared: boolean } | null => {
	const open = toDoOf(view, agent, now);
	const wants = wantsOf(view, agent, open).filter(
		({ reason }) => reason === "waiting" || reason === "failed"
	);
	const item = itemOf(view, agent, wants, open);
	return item && { through: item.through, cleared: item.cleared };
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
	/** The newest of what it counts for began then, which a Dismiss clears up to. */
	readonly through: Timestamp;
	/** The prompt or the oldest action it counts for, when the view has it. */
	readonly attention: AttentionEvent | undefined;
	/**
	 * The actions it asked of you that you haven't put off or dismissed, the
	 * oldest first, or every one you haven't put off once it's cleared.
	 */
	readonly toDo: readonly AttentionEvent[];
};

/**
 * What the agent counts for: the first of `wants` that you haven't
 * dismissed, or else the first that you have. Null when it wants nothing.
 * `open` is what `toDoOf` gives.
 */
const itemOf = (
	view: ViewState,
	agent: Agent,
	wants: readonly Want[],
	open: readonly AttentionEvent[]
): BadgeItem | null => {
	const counted = wants.find((want) => !want.cleared) ?? wants[0];
	if (!counted) return null;
	const fresh = open.filter((event) => !isDismissed(view, agent, event.created_at));
	const toDo = fresh.length > 0 ? fresh : open;
	const { reason, since, cleared, attention } = counted;
	const through = isAction(attention) ? (toDo.at(-1)?.created_at ?? since) : since;
	return { agent, reason, since, cleared, attention, toDo, through };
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
		const open = toDoOf(view, agent, now);
		const item = itemOf(view, agent, wantsOf(view, agent, open), open);
		if (item && counts.includes(item.reason) && countsFor(agent, item.reason)) items.push(item);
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
