// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The buttons a push shows, by its category. A permission push has Deny;
// saying yes takes opening its card, since a notification shows only part
// of a request. A request to reach another agent has Allow once beside
// Deny: it lets the one call go and nothing lasts, so a quick tap can't
// widen access for good. A request for access an agent doesn't have, such
// as a test device, has For 1 hour between them: it ends on its own, and
// Always takes opening the card. An action an agent asks you to do has
// Done, Remind me in an hour, and Can't do it with a field for why; one
// that asks for a value has a field for it in place of Done, one that asks
// for a secret only opens the app, since a secret is never typed in a
// notification, and an optional one offers its fallback. A run that waits
// for your review has Reject only: approving takes opening its card, since
// a notification shows only part of the run. None of these approves
// anything. Each button waits for the phone to be unlocked.

import { t } from "@maxhq/shared/i18n";

import type { NotificationAction } from "expo-notifications";

import { ACTION_BUTTONS, ACTION_CATEGORIES, ACTION_WORDS } from "@maxhq/shared/actions/actions";
import { isActionButton, remindLabel } from "@maxhq/shared/push/action-buttons";
import { GATE_ANSWER_WORDS, RUN_GATE_REJECT_ACTION } from "@maxhq/shared/run-gates/answer";
import {
	ACCESS_CATEGORY,
	ALLOW_ONCE_ACTION,
	DENY_ACTION,
	FOR_HOUR_ACTION,
	PERMISSION_CATEGORY,
	REACH_CATEGORY,
} from "@maxhq/shared/push/push";

/** The category maxd gives a push about a run that waits for your review. */
export const RUN_GATE_CATEGORY = "run-gate";

/** A category's ID and its buttons, as expo-notifications sets them. */
export type PushCategory = {
	readonly id: string;
	readonly actions: NotificationAction[];
};

/** A button's field: what it says while empty, and its send button on an iPhone. */
type Field = { readonly placeholder: string; readonly submit: string };

/**
 * The categories, with each button opening the app where the phone can't
 * answer from the background (`opensApp`). Open always opens it.
 */
export const pushCategories = (opensApp: boolean): PushCategory[] => {
	const button = (
		identifier: string,
		buttonTitle: string,
		field?: Field,
		opens = opensApp
	): NotificationAction => ({
		identifier,
		buttonTitle,
		...(field
			? { textInput: { placeholder: field.placeholder, submitButtonTitle: field.submit } }
			: {}),
		options: {
			opensAppToForeground: opens,
			isAuthenticationRequired: true,
			isDestructive: identifier === DENY_ACTION || identifier === RUN_GATE_REJECT_ACTION,
		},
	});
	const deny = button(DENY_ACTION, t("Deny"));
	const allowOnce = button(ALLOW_ONCE_ACTION, t("Allow once"));
	const forHour = button(FOR_HOUR_ACTION, t("For 1 hour"));
	const done = button(ACTION_BUTTONS.done, ACTION_WORDS.done);
	const send = button(ACTION_BUTTONS.send, t("Send"), {
		placeholder: t("Your answer"),
		submit: t("Send"),
	});
	const remind = button(ACTION_BUTTONS.remind, remindLabel());
	const cant = button(ACTION_BUTTONS.cant, t("Can't do it…"), {
		placeholder: t("Why not, or what to do instead"),
		submit: t("Send"),
	});
	const fallback = button(ACTION_BUTTONS.fallback, ACTION_WORDS.fallbackNow);
	const open = button(ACTION_BUTTONS.open, t("Open to enter"), undefined, true);
	const reject = button(RUN_GATE_REJECT_ACTION, GATE_ANSWER_WORDS.reject);
	return [
		{ id: PERMISSION_CATEGORY, actions: [deny] },
		{ id: REACH_CATEGORY, actions: [allowOnce, deny] },
		{ id: ACCESS_CATEGORY, actions: [allowOnce, forHour, deny] },
		{ id: ACTION_CATEGORIES.action, actions: [done, remind, cant] },
		{ id: ACTION_CATEGORIES.value, actions: [send, remind, cant] },
		{ id: ACTION_CATEGORIES.secret, actions: [open, remind] },
		{ id: ACTION_CATEGORIES.optional, actions: [done, fallback, remind] },
		{ id: RUN_GATE_CATEGORY, actions: [reject] },
	];
};

/** Whether a button answers in place, rather than opening the agent. */
export const answersInPlace = (action: string): boolean =>
	action === DENY_ACTION ||
	action === ALLOW_ONCE_ACTION ||
	action === FOR_HOUR_ACTION ||
	action === RUN_GATE_REJECT_ACTION ||
	isActionButton(action);
