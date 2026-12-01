// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Prompts through Do Not Disturb, on Android. The prompts channel asks to
// sound through it, which Android grants only to an app the person has
// given Do Not Disturb access. That access also lets an app turn Do Not
// Disturb on or off and change its rules, so Settings, Notifications says
// so before it opens the system's list where the person allows it. MaxHQ
// never changes Do Not Disturb itself. Android may also keep a channel as
// the person last set it, so the row reads the channel back for what's
// true and offers the channel's own page, where its Override Do Not
// Disturb switch is. This part imports no React Native so it can be tested.

import { t } from "@maxhq/shared/i18n";

/** An Android settings page to open, as React Native's Linking.sendIntent takes it. */
export type SettingsIntent = {
	readonly action: string;
	readonly extras: readonly { readonly key: string; readonly value: string }[];
};

/** The system's list of apps with Do Not Disturb access. */
export const DND_ACCESS: SettingsIntent = {
	action: "android.settings.NOTIFICATION_POLICY_ACCESS_SETTINGS",
	extras: [],
};

/** One of the app's notification channels, in the system's settings. */
export const channelSettings = (app: string, channel: string): SettingsIntent => ({
	action: "android.settings.CHANNEL_NOTIFICATION_SETTINGS",
	extras: [
		{ key: "android.provider.extra.APP_PACKAGE", value: app },
		{ key: "android.provider.extra.CHANNEL_ID", value: channel },
	],
});

/**
 * The line under the row, by whether the prompts channel sounds through Do
 * Not Disturb, or null while the phone hasn't said yet.
 */
export const dndNote = (through: boolean | null): string =>
	through === null
		? t("Checking…")
		: through
			? t("On. They sound while Do Not Disturb is on.")
			: t("Off. They stay quiet while Do Not Disturb is on.");

/** What allowing it gives MaxHQ, said before the system's page opens. `channel` is the prompts channel's name. */
export const dndAccessNote = (channel: string): string =>
	t(
		"Allow opens Android's list of apps with Do Not Disturb access. Android needs that access before a channel can sound through Do Not Disturb, and it also lets an app turn Do Not Disturb on or off and change its rules. MaxHQ only marks its {{channel}} channel. Take it back in the same list. If notifications stay quiet after you allow it, turn on Override Do Not Disturb on the channel's page.",
		{ channel }
	);
