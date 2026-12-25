// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The buttons on an action's push, and what each sends from the lock
// screen: Done, a value typed in the notification, Can't do it with the
// reason typed beside it, Use the fallback now, and Remind me, which puts
// the action off for an hour. None of them approves anything: each only
// says what you did or when to ask again. A secret is never typed in a
// notification, so its push only opens the app, as Open does. A typed
// value is checked here as maxd checks it, so a slip says why at once
// instead of going nowhere. Each answer goes through the same retry as a
// request's Deny, and a refusal from the device comes back with its reason
// so the phone can say it.

import { t } from "../i18n";

import {
	ACTION_BUTTONS,
	cantAnswer,
	checkValue,
	doneAnswer,
	fallbackAnswer,
	laterChange,
	PUSH_REMIND_MINUTES,
	TIME,
} from "../actions/actions";
import { isLate } from "../agent-view/answer";
import type { ActionChange, AttentionAnswer, AttentionId, Timestamp } from "../bindings";
import { failureLine } from "../data/failure";
import type { ActionResult } from "../data/source";
import { minutesText } from "../settings/minutes";
import { answerFromButton, type PushAction, type PushTarget } from "./push";

/** The action buttons that answer from the notification, without opening the app. */
const IN_PLACE: ReadonlySet<string> = new Set([
	ACTION_BUTTONS.done,
	ACTION_BUTTONS.send,
	ACTION_BUTTONS.cant,
	ACTION_BUTTONS.fallback,
	ACTION_BUTTONS.remind,
]);

/** Whether a button is one of an action's that answers in place. Open isn't: it opens the app. */
export const isActionButton = (action: string): boolean => IN_PLACE.has(action);

/** What Remind me says, as long as it puts the action off. */
export const remindLabel = (): string =>
	t("Remind me in {{time}}", { time: minutesText(PUSH_REMIND_MINUTES) });

/** What a button sends: an answer, a change that isn't one, or why nothing can go. */
export type ActionStep =
	| { readonly kind: "answer"; readonly answer: AttentionAnswer }
	| { readonly kind: "change"; readonly change: ActionChange }
	| { readonly kind: "wrong"; readonly reason: string };

/** What maxd asks for when Can't do it comes without a reason, said here first. */
const NO_REASON = "Say why you can't, so the agent can find another way.";

/**
 * What `button` sends with `typed`, the text from its field, for an action
 * whose push says `action` of it, or null for a button that isn't one of
 * an action's in-place buttons. A value of a kind the push didn't say is
 * checked as text, and the device checks it again.
 */
export const actionStep = (
	button: string,
	typed: string | null | undefined,
	action: PushAction | undefined,
	now: Timestamp
): ActionStep | null => {
	const text = typed ?? "";
	switch (button) {
		case ACTION_BUTTONS.done:
			return { kind: "answer", answer: doneAnswer() };
		case ACTION_BUTTONS.send: {
			const kind = action?.value?.kind ?? "text";
			// Only Open is offered for a secret, so one typed here goes nowhere.
			if (kind === "secret") return { kind: "wrong", reason: t("Open MaxHQ to answer") };
			const checked = checkValue(kind, text);
			return checked.ok
				? { kind: "answer", answer: doneAnswer(null, checked.value) }
				: { kind: "wrong", reason: checked.reason };
		}
		case ACTION_BUTTONS.cant:
			return text.trim()
				? { kind: "answer", answer: cantAnswer(text) }
				: { kind: "wrong", reason: t(NO_REASON) };
		case ACTION_BUTTONS.fallback:
			return { kind: "answer", answer: fallbackAnswer() };
		case ACTION_BUTTONS.remind:
			return {
				kind: "change",
				change: laterChange(now + PUSH_REMIND_MINUTES * TIME.MINUTE),
			};
		default:
			return null;
	}
};

/** How an action button's answer went. */
export type ActionButtonOutcome =
	/** It went, or another answer was first, which the card shows. */
	| { readonly outcome: "sent" }
	/** It never reached the device, so the phone says to open MaxHQ. */
	| { readonly outcome: "unreached" }
	/** It was wrong as typed, or the device turned it down, for this reason. */
	| { readonly outcome: "refused"; readonly reason: string };

/** What an action button sends through. */
export type ActionCalls = {
	readonly answer: (attention: AttentionId, answer: AttentionAnswer) => Promise<ActionResult>;
	readonly actionLater?: (attention: AttentionId, change: ActionChange) => Promise<ActionResult>;
};

/**
 * Sends an action button's answer or change, trying again while the device
 * isn't connected or its view isn't in yet, as a request's Deny does. A
 * value that fails its check never leaves the phone, and a refusal from the
 * device comes back with why. One that lost to another answer is no
 * failure here: the card says who answered.
 */
export const answerActionButton = async (
	button: string,
	typed: string | null | undefined,
	target: PushTarget,
	calls: ActionCalls,
	now: Timestamp,
	patience?: number,
	wait?: (ms: number) => Promise<void>
): Promise<ActionButtonOutcome> => {
	const { attention } = target;
	if (!attention) return { outcome: "unreached" };
	const step = actionStep(button, typed, target.action, now);
	if (!step) return { outcome: "unreached" };
	if (step.kind === "wrong") return { outcome: "refused", reason: step.reason };
	const later = calls.actionLater;
	let go: () => Promise<ActionResult>;
	if (step.kind === "answer") go = () => calls.answer(attention, step.answer);
	else if (later) go = () => later(attention, step.change);
	// A source that can't put actions off sends nothing, and the phone says to open MaxHQ.
	else return { outcome: "unreached" };
	const seen: { result?: ActionResult } = {};
	const send = async () => {
		const result = await go();
		seen.result = result;
		return result;
	};
	const outcome = await answerFromButton(send, patience, wait);
	if (outcome === "unreached") return { outcome };
	const { result } = seen;
	const failure = result && !isLate(result) ? failureLine(result) : null;
	return failure ? { outcome: "refused", reason: failure } : { outcome: "sent" };
};
