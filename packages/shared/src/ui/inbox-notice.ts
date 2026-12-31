// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The inbox changes you make from the sidebar and the notice they leave:
// "Settled 3 agents" with an Undo for five seconds, or what went wrong.
// Auto-settles that arrive live leave a notice too, whose Undo brings the
// agents back. A worktree that stayed when you deleted its agent leaves a
// line until you dismiss it. One of these lives with each window's services.

import { t } from "../i18n";

import { createStore, type StoreApi } from "zustand/vanilla";

import type { Agent, AgentId, Timestamp } from "../bindings";
import { whyNot } from "../data/failure";
import type { ActionResult, DataSource, Unsubscribe } from "../data/source";
import { perSource } from "../lib/per-source";
import {
	autoSettledText,
	doneText,
	failureLines,
	type InboxStep,
	newlyAutoSettled,
	undoSteps,
} from "../view/inbox-actions";
import type { ViewStore } from "../view/store";

import type { KeptWorktree } from "./delete-agents";

/** How long a notice offers its Undo. */
export const UNDO_MS = 5000;

// How long after its answer a change still counts as yours, so the view
// changes it brings aren't taken for auto-settle's.
const SETTLE_DOWN_MS = 2000;

/** The notice after a change. */
export type InboxNotice = {
	/** Tells one notice from the next, for a key. */
	readonly id: number;
	/** What happened, such as "Settled 3 agents". */
	readonly text: string;
	/** The calls that undo it, or none for a change that only starts once its Undo runs out. */
	readonly undo: readonly InboxStep[];
	/** Whether it has an Undo, which a change its device can't take back doesn't. */
	readonly undoes: boolean;
};

/** A change no device can take back, so it waits while its notice offers an Undo. */
export type WaitingChange = {
	/** Makes the change, once the notice goes without its Undo. */
	readonly go: () => void;
	/** Puts back what the window showed of it. */
	readonly back: () => void;
};

/** What the sidebar shows under its list. */
export type InboxNoticeState = {
	/** The last change's notice, while its Undo lasts. */
	readonly notice: InboxNotice | null;
	/** What went wrong, one sentence for each reason, until dismissed. */
	readonly failures: readonly string[];
	/** The worktrees that stayed when their agents went, until dismissed. */
	readonly kept: readonly KeptWorktree[];
};

/** The notice store and what it needs to make changes. */
export type InboxNotices = {
	readonly store: StoreApi<InboxNoticeState>;
	readonly source: DataSource;
	readonly view: ViewStore;
	/** The time the notice's words describe. */
	readonly now: () => Timestamp;
	// Agents with a change of yours in flight, and how many.
	readonly ours: Map<AgentId, number>;
	timer?: ReturnType<typeof setTimeout>;
	/** The change that waits on the notice that shows, if it's one of those. */
	waiting?: WaitingChange | undefined;
	nextId: number;
};

/** A store with no notice, for one window. */
export const createInboxNotices = (
	source: DataSource,
	view: ViewStore,
	now: () => Timestamp = Date.now
): InboxNotices => ({
	store: createStore<InboxNoticeState>(() => ({ notice: null, failures: [], kept: [] })),
	source,
	view,
	now,
	ours: new Map(),
	nextId: 1,
});

/** The notices of one window, or of the phone's app, which all its parts share. */
export const noticesOf = perSource(({ source, view }: Pick<InboxNotices, "source" | "view">) =>
	createInboxNotices(source, view)
);

// Takes the notice off, and with it the chance to undo, so a change that
// waited goes on.
const hide = (notices: InboxNotices) => {
	clearTimeout(notices.timer);
	const { waiting } = notices;
	notices.waiting = undefined;
	notices.store.setState({ notice: null });
	waiting?.go();
};

const show = (
	notices: InboxNotices,
	text: string,
	undo: readonly InboxStep[],
	waiting?: WaitingChange
) => {
	hide(notices);
	notices.waiting = waiting;
	const undoes = undo.length > 0 || waiting !== undefined;
	notices.store.setState({ notice: { id: notices.nextId++, text, undo, undoes } });
	notices.timer = setTimeout(() => hide(notices), UNDO_MS);
};

/** Leaves a notice for a change that starts once its Undo runs out. */
export const offerUndo = (notices: InboxNotices, text: string, waiting: WaitingChange): void =>
	show(notices, text, [], waiting);

/** Leaves a notice for a change that's done, which `back` undoes. */
export const offerBack = (notices: InboxNotices, text: string, back: () => void): void =>
	offerUndo(notices, text, { go: () => {}, back });

const hold = (notices: InboxNotices, agents: readonly AgentId[]) => {
	for (const id of agents) notices.ours.set(id, (notices.ours.get(id) ?? 0) + 1);
};

const release = (notices: InboxNotices, agents: readonly AgentId[]) => {
	setTimeout(() => {
		for (const id of agents) {
			const left = (notices.ours.get(id) ?? 1) - 1;
			if (left > 0) notices.ours.set(id, left);
			else notices.ours.delete(id);
		}
	}, SETTLE_DOWN_MS);
};

/** How a change ended for each agent: the ones it went through for, and the rest. */
export type InboxOutcome = {
	/** The agents it went through for, as they were before it. */
	readonly done: readonly Agent[];
	/** What went wrong, one sentence for each reason. */
	readonly failures: readonly string[];
};

/** Makes the calls, one after another, and sorts each agent's answer. */
const run = async (notices: InboxNotices, steps: readonly InboxStep[]): Promise<InboxOutcome> => {
	const done: Agent[] = [];
	const failures: string[] = [];
	for (const step of steps) {
		if (step.agents.length === 0) continue;
		const { view } = notices.view.getState();
		const before = step.agents.map((id) => view.tables.agent.get(id));
		hold(notices, step.agents);
		let results: readonly ActionResult[];
		try {
			results = await notices.source.setInbox([...step.agents], step.change);
		} catch (error) {
			const reason = error instanceof Error ? error.message : String(error);
			results = step.agents.map(
				() => ({ status: "error", error: { kind: "failed", message: reason } }) as const
			);
		} finally {
			release(notices, step.agents);
		}
		const failed: { agent: Agent; reason: string }[] = [];
		before.forEach((agent, i) => {
			if (!agent) return;
			const result = results[i];
			const reason = result ? whyNot(result) : t("No answer came back");
			if (reason === null) done.push(agent);
			else failed.push({ agent, reason });
		});
		failures.push(...failureLines(step.change, failed));
	}
	return { done, failures };
};

/**
 * Makes a change and leaves its notice: what it did with an Undo that puts
 * the agents back as they were, and what went wrong for any it didn't do.
 * `text` words the notice when the change alone can't, such as a snooze to
 * each account's own reset.
 */
export const changeInbox = async (
	notices: InboxNotices,
	steps: readonly InboxStep[],
	text?: (done: readonly Agent[]) => string
): Promise<InboxOutcome> => {
	const outcome = await run(notices, steps);
	const first = steps[0];
	const words =
		outcome.done.length === 0 || !first
			? null
			: text
				? text(outcome.done)
				: doneText(first.change, outcome.done, notices.now());
	if (words !== null && first) {
		show(notices, words, undoSteps(notices.view.getState().view, first.change, outcome.done));
	}
	notices.store.setState({ failures: outcome.failures });
	return outcome;
};

/** Undoes the change the notice is for, while its Undo lasts. Whether there was one. */
export const undoNotice = (notices: InboxNotices): boolean => {
	const notice = notices.store.getState().notice;
	if (!notice?.undoes) return false;
	notices.waiting?.back();
	notices.waiting = undefined;
	hide(notices);
	void run(notices, notice.undo).then(({ failures }) => notices.store.setState({ failures }));
	return true;
};

/** Hides the notice before its time. */
export const dismissNotice = (notices: InboxNotices): void => hide(notices);

/** Shows what went wrong with something that never reached a device. */
export const showFailure = (notices: InboxNotices, text: string): void =>
	notices.store.setState({ failures: [text] });

/** Hides what went wrong. */
export const dismissFailures = (notices: InboxNotices): void =>
	notices.store.setState({ failures: [] });

/** Shows the worktrees that stayed, after any already there. */
export const showKept = (notices: InboxNotices, kept: readonly KeptWorktree[]): void => {
	if (kept.length === 0) return;
	const paths = new Set(kept.map((one) => one.path));
	notices.store.setState((s) => ({
		kept: [...s.kept.filter((one) => !paths.has(one.path)), ...kept],
	}));
};

/** Hides the worktrees that stayed. */
export const dismissKept = (notices: InboxNotices): void => notices.store.setState({ kept: [] });

/**
 * Leaves a notice whenever auto-settle settles agents while the window
 * watches, with an Undo that unsettles them. Returns a function that stops.
 */
export const watchAutoSettles = (notices: InboxNotices): Unsubscribe =>
	notices.view.subscribe((next, previous) => {
		const settled = newlyAutoSettled(previous.view, next.view).filter(
			(agent) => !notices.ours.has(agent.id)
		);
		if (settled.length === 0) return;
		show(notices, autoSettledText(settled.length), [
			{ agents: settled.map((agent) => agent.id), change: { change: "unsettle" } },
		]);
	});
