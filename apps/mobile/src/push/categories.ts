// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The buttons a push shows, by its category. A permission push has Deny;
// saying yes takes opening its card, since a notification shows only part
// of a request. A request to reach another agent has Allow once beside
// Deny: it lets the one call go and nothing lasts, so a quick tap can't
// widen access for good. Each button waits for the phone to be unlocked.

import { t } from "@maxhq/shared/i18n";

import type { NotificationAction } from "expo-notifications";

import {
	ALLOW_ONCE_ACTION,
	DENY_ACTION,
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
	const deny: NotificationAction = {
		identifier: DENY_ACTION,
		buttonTitle: t("Deny"),
		options: {
			opensAppToForeground: opensApp,
			isAuthenticationRequired: true,
			isDestructive: true,
		},
	};
	const allowOnce: NotificationAction = {
		identifier: ALLOW_ONCE_ACTION,
		buttonTitle: t("Allow once"),
		options: {
			opensAppToForeground: opensApp,
			isAuthenticationRequired: true,
			isDestructive: false,
		},
	};
	return [
		{ id: PERMISSION_CATEGORY, actions: [deny] },
		{ id: REACH_CATEGORY, actions: [allowOnce, deny] },
	];
};

/** Whether a button answers in place, rather than opening the agent. */
export const answersInPlace = (action: string): boolean =>
	action === DENY_ACTION || action === ALLOW_ONCE_ACTION;
