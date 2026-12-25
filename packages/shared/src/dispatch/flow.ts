// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Asking the dispatcher, the same on every client: what you've typed and
// the files with it, the call on its way, a note when something didn't go
// through, and how the last plan you confirmed went. Asking, confirming and
// dismissing go through here; each client keeps one of these and draws it
// its own way.

import { createStore, type StoreApi } from "zustand/vanilla";

import type { AccountId, Agent, DeviceId, Dispatcher, Plan, PlanOutcome } from "../bindings";
import { failureOf } from "../data/failure";
import type { ActionResult, DataSource } from "../data/source";
import { t } from "../i18n";
import { perSource } from "../lib/per-source";
import { draftOf, NOTHING_TYPED, typedFor, typedOf } from "../pills/answer";
import { type Draft, fileKeys, withFilesAfter, withoutFiles } from "../pills/draft";
import type { InlineRef } from "../pills/wire";
import { sentence } from "../status/format";
import type { ViewState } from "../view/replica";

import { isWorking } from "./conversation";
import type { ReadyRequest } from "./files";

/** A plan you confirmed, and how each of its items went. */
export type PlanRun = { readonly plan: Plan; readonly results: readonly PlanOutcome[] };

/** Where asking the dispatcher stands. */
export type DispatchState = {
	/** What you've typed and not sent yet, with a mark where each pill sits. */
	readonly text: string;
	/** The pills in what you've typed. A file's names it by the client's own key. */
	readonly refs: readonly InlineRef[];
	/** The files beside the text, by key, such as in the phone's strip. They go after it. */
	readonly loose: readonly string[];
	/** Set once you ask for a new conversation, until your next request starts it. */
	readonly fresh: boolean;
	/** Set while a request, a confirm or a dismiss is on its way. */
	readonly busy: boolean;
	/** Set while a request waits for its files, before it goes. */
	readonly waiting: boolean;
	/** What went wrong last, as a sentence. */
	readonly note: string | null;
	/** The plan you confirmed last, until you ask again or start over. */
	readonly ran: PlanRun | null;
};

/** The state and the calls it makes. */
export type DispatchFlow = {
	readonly store: StoreApi<DispatchState>;
	readonly source: Pick<DataSource, "askDispatcher" | "confirmPlan" | "dismissPlan">;
};

/** Nothing typed, asked or confirmed yet. */
export const createDispatchFlow = (source: DispatchFlow["source"]): DispatchFlow => ({
	store: createStore<DispatchState>(() => ({
		...NOTHING_TYPED,
		loose: [],
		fresh: false,
		busy: false,
		waiting: false,
		note: null,
		ran: null,
	})),
	source,
});

/**
 * The app's one flow over `source`, which everything that shows the
 * dispatcher shares, such as the bar and the dispatcher's own pane.
 */
export const dispatchFlowOf: (source: DispatchFlow["source"]) => DispatchFlow =
	perSource(createDispatchFlow);

/** Keeps what you typed, and the pills in it. */
export const setDraft = (flow: DispatchFlow, text: string, refs: readonly InlineRef[] = []): void =>
	flow.store.setState({ text, refs });

/** Keeps the files beside the text, by key. */
export const setLoose = (flow: DispatchFlow, loose: readonly string[]): void =>
	flow.store.setState({ loose });

/** The draft with the files beside it, as one request. */
const wholeDraft = (state: DispatchState): Draft => {
	const { segments, gitItems } = draftOf({ text: state.text.trim(), refs: state.refs });
	return { segments: withFilesAfter(segments, state.loose), gitItems };
};

/** The keys of the files the draft holds, in the text or beside it. */
export const draftFileKeys = (state: Pick<DispatchState, "text" | "refs" | "loose">): string[] => [
	...new Set([...fileKeys(draftOf(state).segments), ...state.loose]),
];

/** Whether the draft holds something to send. */
export const hasDraft = (state: Pick<DispatchState, "text" | "loose">): boolean =>
	state.text.trim() !== "" || state.loose.length > 0;

/**
 * What stays in the box once a request went: nothing, or when you typed on
 * meanwhile, all of it but the files that went.
 */
const leftAfter = (
	sent: DispatchState,
	now: DispatchState
): Pick<DispatchState, "text" | "refs" | "loose"> => {
	if (now.text === sent.text && now.loose === sent.loose) return { ...NOTHING_TYPED, loose: [] };
	const went = new Set(draftFileKeys(sent));
	const { segments, gitItems } = draftOf(now);
	return {
		...typedOf({ segments: withoutFiles(segments, went), gitItems }, true),
		loose: now.loose.filter((key) => !went.has(key)),
	};
};

/** The note when there's no Mac account the dispatcher can run as. */
export const SIGN_IN_NOTE = "Sign in to Claude or Codex on this Mac to use the dispatcher.";

/** Where a request goes: the dispatcher's device, and the account it runs as there. */
export type DispatchTarget = {
	readonly device: DeviceId | null;
	readonly account: AccountId | null;
	/** Set when the dispatcher's maxd takes pills; an older one gets them as words. */
	readonly pills?: boolean;
	/** Readies the draft's files and copies, set when the dispatcher's maxd takes files. */
	readonly ready?: (draft: Draft) => Promise<ReadyRequest>;
};

/** A failure as the note under the box. */
export const noteOf = (failure: string): string => `${sentence(failure)}.`;

/** What a call came back with, or why it threw. */
export const tryCall = async (run: () => Promise<ActionResult>): Promise<ActionResult | string> => {
	try {
		return await run();
	} catch (error) {
		return error instanceof Error ? error.message : t("The dispatcher didn't answer");
	}
};

/** Why a call failed, if it did. */
export const failureIn = (result: ActionResult | string): string | null =>
	typeof result === "string" ? result : failureOf(result);

/** The request a draft makes for `target`, or why it can't go. */
const requestOf = async (target: DispatchTarget, draft: Draft): Promise<ReadyRequest> => {
	if (target.ready) return target.ready(draft);
	const { text, refs } = typedFor(typedOf(draft), target.pills ?? false);
	return { input: { text, refs: [...refs], attachments: [] } };
};

/**
 * Sends what you typed, in a new conversation once you started over, once
 * the files with it are ready. Nothing goes while the box is blank or
 * another call is on its way. The box clears once the request is in.
 * Returns whether it went.
 */
export const ask = async (flow: DispatchFlow, target: DispatchTarget): Promise<boolean> => {
	const sent = flow.store.getState();
	if (!hasDraft(sent) || sent.busy) return false;
	const { device, account } = target;
	if (!device || !account) {
		flow.store.setState({ note: t(SIGN_IN_NOTE) });
		return false;
	}
	const waiting = draftFileKeys(sent).length > 0;
	flow.store.setState({ busy: true, waiting, note: null, ran: null });
	const request = await requestOf(target, wholeDraft(sent));
	if ("failure" in request) {
		flow.store.setState({ busy: false, waiting: false, note: request.failure });
		return false;
	}
	flow.store.setState({ waiting: false });
	const { text, refs = [], attachments } = request.input;
	const failure = failureIn(
		await tryCall(() =>
			attachments.length > 0
				? flow.source.askDispatcher(device, text, account, sent.fresh, refs, attachments)
				: flow.source.askDispatcher(device, text, account, sent.fresh, refs)
		)
	);
	flow.store.setState((now) =>
		failure
			? { busy: false, note: noteOf(failure) }
			: { busy: false, fresh: false, ...leftAfter(sent, now) }
	);
	return failure === null;
};

/** Runs the plan shown, and keeps how each item went. Returns whether it ran. */
export const confirm = async (
	flow: DispatchFlow,
	device: DeviceId | null,
	plan: Plan | null
): Promise<boolean> => {
	if (!device || !plan || flow.store.getState().busy) return false;
	flow.store.setState({ busy: true, note: null });
	const result = await tryCall(() => flow.source.confirmPlan(device, plan.id));
	if (typeof result !== "string" && result.status === "ok" && result.data.status === "plan_ran") {
		flow.store.setState({ busy: false, ran: { plan, results: result.data.results } });
		return true;
	}
	flow.store.setState({
		busy: false,
		note: noteOf(failureIn(result) ?? t("The plan didn't run")),
	});
	return false;
};

/** Drops the plan shown, so nothing in it runs. Returns whether it went. */
export const dismiss = async (
	flow: DispatchFlow,
	device: DeviceId | null,
	plan: Plan | null
): Promise<boolean> => {
	if (!device || !plan || flow.store.getState().busy) return false;
	flow.store.setState({ busy: true, note: null });
	const failure = failureIn(await tryCall(() => flow.source.dismissPlan(device, plan.id)));
	flow.store.setState({ busy: false, note: failure ? noteOf(failure) : null });
	return failure === null;
};

/** Leaves the conversation, so your next request starts a new one. */
export const startOver = (flow: DispatchFlow): void =>
	flow.store.setState({ fresh: true, ran: null, note: null });

/** The conversation's agent, unless you started over since. */
export const talkingTo = (
	view: ViewState,
	state: DispatchState,
	dispatcher: Dispatcher | undefined
): Agent | undefined =>
	state.fresh || !dispatcher?.agent ? undefined : view.tables.agent.get(dispatcher.agent);

/** The plan waiting on you, unless you started over since. */
export const shownPlan = (state: DispatchState, dispatcher: Dispatcher | undefined): Plan | null =>
	state.fresh ? null : (dispatcher?.plan ?? null);

/** Whether there's anything to show under the box: a conversation, a call, a note or results. */
export const hasPanel = (state: DispatchState, talking: Agent | undefined): boolean =>
	talking !== undefined || state.fresh || state.busy || state.note !== null || state.ran !== null;

/**
 * Whether the dispatcher is in use: a call on its way, the conversation
 * working or asking you something, or a plan waiting on you.
 */
export const inUse = (
	state: DispatchState,
	talking: Agent | undefined,
	plan: Plan | null
): boolean =>
	state.busy ||
	plan !== null ||
	(talking !== undefined && (isWorking(talking) || talking.activity.state === "needs_input"));
