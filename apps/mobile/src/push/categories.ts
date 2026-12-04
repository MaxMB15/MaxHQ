// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The buttons a push shows, by its category. A permission push has Deny;
// saying yes takes opening its card, since a notification shows only part
// of a request. A request to reach another agent has Allow once beside
// Deny: it lets the one call go and nothing lasts, so a quick tap can't
// widen access for good. A request for access an agent doesn't have, such
// as a test device, has For 1 hour between them: it ends on its own, and
// Always takes opening the card. Each button waits for the phone to be
// unlocked.

import { t } from "@maxhq/shared/i18n";

import type { NotificationAction } from "expo-notifications";

import {
	ACCESS_CATEGORY,
	ALLOW_ONCE_ACTION,
	DENY_ACTION,
	FOR_HOUR_ACTION,
	PERMISSION_CATEGORY,
	REACH_CATEGORY,
} from "@maxhq/shared/push/push";

/** A category's ID and its buttons, as expo-notifications sets them. */
export type PushCategory = {
	readonly id: string;
	readonly actions: NotificationAction[];
};

/**
 * The categories, with each button opening the app where the phone can't
 * answer from the background (`opensApp`).
 */
export const pushCategories = (opensApp: boolean): PushCategory[] => {
	const button = (identifier: string, buttonTitle: string): NotificationAction => ({
		identifier,
		buttonTitle,
		options: {
			opensAppToForeground: opensApp,
			isAuthenticationRequired: true,
			isDestructive: identifier === DENY_ACTION,
		},
	});
	const deny = button(DENY_ACTION, t("Deny"));
	const allowOnce = button(ALLOW_ONCE_ACTION, t("Allow once"));
	const forHour = button(FOR_HOUR_ACTION, t("For 1 hour"));
	return [
		{ id: PERMISSION_CATEGORY, actions: [deny] },
		{ id: REACH_CATEGORY, actions: [allowOnce, deny] },
		{ id: ACCESS_CATEGORY, actions: [allowOnce, forHour, deny] },
	];
};

/** Whether a button answers in place, rather than opening the agent. */
export const answersInPlace = (action: string): boolean =>
	action === DENY_ACTION || action === ALLOW_ONCE_ACTION || action === FOR_HOUR_ACTION;
