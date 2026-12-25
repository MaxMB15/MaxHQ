// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// How a request's card sends its answer: it waits for the link to the
// device when that's still down, goes on when you lock the phone, and says
// what it waits for. The shared send-answer.ts tells the rules.

import { useI18n } from "@maxhq/shared/i18n";

import { useCallback } from "react";

import { type SendState, useSend } from "@maxhq/shared/agent-view/answer";
import { answerWaitsFor, sendAnswer } from "@maxhq/shared/agent-view/send-answer";
import type { AgentId, AttentionAnswer, AttentionId } from "@maxhq/shared/bindings";

import { whileLinked } from "../../platform/background";
import { useServices, useView } from "../../services";

export const useAnswer = (
	attention: AttentionId,
	agent?: AgentId
): {
	readonly state: SendState;
	readonly submit: (answer: AttentionAnswer) => void;
	/** What the card says while the answer is on its way. */
	readonly sending: string;
} => {
	const { t } = useI18n();
	const { source, view } = useServices();
	const send = useCallback(
		(answer: AttentionAnswer) =>
			whileLinked((cut) =>
				sendAnswer(view, source, attention, answer, { agent, stop: cut.happened })
			),
		[source, view, attention, agent]
	);
	const [state, submit] = useSend(send);
	const device = useView((s) =>
		state.state === "sending" ? answerWaitsFor(s.view, attention, agent) : null
	);
	const sending =
		device === null ? t("Sending") : t("Sends once {{device}} is connected", { device });
	return { state, submit, sending };
};
