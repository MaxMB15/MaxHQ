// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Sending the answer a request's card gives from the phone. A tap right
// after the app opens comes before the link to the device is back, so the
// answer waits for it, as a notification's buttons do. It only ever goes to
// the request the card showed: once the view has that request with other
// words or choices, nothing is sent.

import type { AgentId, AttentionAnswer, AttentionEvent, AttentionId } from "../bindings";
import { neverLeft, withPatience } from "../data/patience";
import type { ActionResult, DataSource } from "../data/source";
import { t } from "../i18n";
import type { ViewState } from "../view/replica";
import { deviceName, isConnected } from "../view/select";
import type { ViewStore } from "../view/store";

import { agentDevice } from "./move-agent";

/** What an answer, or a message that skips a prompt, says when the request isn't there as you saw it. */
export const requestChanged = (): string =>
	t("The request changed while MaxHQ was reconnecting, so nothing was sent. Look at it again.");

// What a request asks, apart from its clocks.
const asks = (event: AttentionEvent): string =>
	JSON.stringify([event.kind, event.summary, event.options, event.accepts_text]);

export type AnswerOptions = {
	/** The agent that asks, which finds the device of a request that closed. */
	readonly agent?: AgentId;
	/** Whether to stop waiting for the link. */
	readonly stop?: () => boolean;
};

/** Answers a request, waiting for its device's link when that's down. */
export const sendAnswer = (
	store: ViewStore,
	source: Pick<DataSource, "answer">,
	attention: AttentionId,
	answer: AttentionAnswer,
	{ agent, stop = () => false }: AnswerOptions = {}
): Promise<ActionResult> => {
	const now = () => store.getState().view.tables.attention.get(attention);
	const shown = now();
	const from = agent ?? shown?.agent;
	return withPatience(
		async () => {
			const asked = now();
			return shown && asked && asks(asked) !== asks(shown)
				? { status: "error", error: { kind: "failed", message: requestChanged() } }
				: source.answer(attention, answer, [], from);
		},
		{ again: (result) => neverLeft(result) && !stop() }
	);
};

/** The device an answer waits for, by name, or null while its link is up. */
export const answerWaitsFor = (
	view: ViewState,
	attention: AttentionId,
	agent?: AgentId
): string | null => {
	const asked = view.tables.attention.get(attention);
	const from = view.tables.agent.get(agent ?? asked?.agent ?? "");
	const device = asked?.away?.home ?? (from ? agentDevice(view, from) : null);
	return device === null || isConnected(view, device) ? null : deviceName(view, device);
};
