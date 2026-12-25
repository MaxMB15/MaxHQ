// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Going to the request an agent waits on: the approval, question or action
// card in its timeline. The composer's "Go to the request" and "Go to the
// action", ⌘J, the bell and a notification's click ask for it. The agent's
// list scrolls to the card and focuses it, so Enter answers an approval or
// does an action and 1 to 9 pick a question's options. A list that isn't
// mounted yet takes the ask when it mounts, if that's soon. The card only
// takes the focus while you've done nothing since, such as type.

import type { AgentId, AttentionId, ItemId, TimelineItem } from "@maxhq/shared/bindings";
import type { TimelineState } from "@maxhq/shared/timeline/apply";

import { actedSince, goOnPurpose } from "@/lib/meant-keys";
import { isOpen } from "@maxhq/shared/agent-view/format";
import { ASK_MS, createAsks } from "./asks";
import { bringIntoView, type JumpTarget, seekItem } from "./jump";

/**
 * Marks a card that waits on you, which a request or a move to its pane
 * focuses. `WaitingCard` sets it, and the ask before a send that gives control.
 */
export const WAITING_CARD = "data-waiting-card";

/**
 * Marks what a lead's view shows of the agents it started. Nothing ever
 * focuses a card in there but you, so no key meant for the lead answers it.
 */
export const STARTED_ASKS = "data-started-asks";

/** How long an ask waits for the list to mount, then for its card to come. */
export { ASK_MS };

/** One ask to go to an agent's request. */
export type RequestAsk = {
	/** The request to go to, when the agent's activity names one. */
	readonly attention: AttentionId | null;
	readonly at: number;
};

const requests = createAsks<AttentionId | null>();

/**
 * Asks the agent's list to show the request it waits on, as you land on its
 * pane. The card then leaves your keys alone for a moment.
 */
export const showRequest = requests.ask;

/** Asks the same because you go to the request yourself, so its keys answer at once. */
export const askForRequest: typeof showRequest = (agent, attention) => {
	goOnPurpose();
	showRequest(agent, attention);
};

/** Takes the agent's ask, unless there's none or it's gone stale. */
export const takeRequest = (agent: AgentId): RequestAsk | null => {
	const ask = requests.take(agent);
	return ask && { attention: ask.what, at: ask.at };
};

/** Hears each ask for the agent. Returns the undo. */
export const watchRequests = requests.watch;

/** Forgets every ask, for tests. */
export const clearRequests = requests.clear;

type Request = Extract<TimelineItem, { kind: "approval" | "question" | "action" }>;

const waits = (item: TimelineItem): item is Request =>
	isOpen(item.status) &&
	((item.kind === "approval" && item.decided === null) ||
		(item.kind === "question" && item.answers === null) ||
		(item.kind === "action" && !item.end));

/**
 * The card waiting on you: the one for `attention`, or else the newest that
 * waits. Null when none does.
 */
export const waitingItem = (
	state: Pick<TimelineState, "items" | "rows">,
	attention: AttentionId | null
): ItemId | null => {
	let newest: ItemId | null = null;
	for (const id of state.rows) {
		const item = state.items.get(id);
		if (!item || !waits(item)) continue;
		if (attention !== null && item.attention === attention) return id;
		newest = id;
	}
	return newest;
};

/**
 * Scrolls the list to the card waiting on you and focuses it, once the
 * timeline has it. A card that already shows stays where it is. When you
 * pressed a key or clicked since `at`, when this was asked, the focus stays
 * where you are. Gives up after `ASK_MS`. Returns the call that stops it.
 */
export const goToRequest = (target: JumpTarget, { attention, at }: RequestAsk): (() => void) => {
	const { timeline, scroller } = target;
	let stopSeek: (() => void) | null = null;
	let done = false;
	const stop = () => {
		done = true;
		unsubscribe();
		clearTimeout(timer);
		stopSeek?.();
	};
	const shown = (row: HTMLElement) => {
		stop();
		const card = row.querySelector<HTMLElement>(`[${WAITING_CARD}]`);
		if (!card) return;
		bringIntoView(scroller, card.getBoundingClientRect());
		// After a shortcut that opened the pane hands the focus to its composer.
		setTimeout(() => {
			if (!actedSince(at)) card.focus({ preventScroll: true });
		}, 0);
	};
	const check = () => {
		if (done || stopSeek) return;
		const state = timeline.store.getState();
		if (state.status === "failed") return stop();
		if (state.status !== "ready") return;
		const item = waitingItem(state, attention);
		if (item === null) return;
		unsubscribe();
		stopSeek = seekItem(target, item, shown, stop, { center: false });
	};
	const unsubscribe = timeline.store.subscribe(check);
	const timer = setTimeout(stop, ASK_MS);
	check();
	return stop;
};
