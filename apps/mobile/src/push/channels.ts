// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Android's notification channels, one per push kind and named after its
// switch, so each can be changed in the system's settings. The push
// module shows each push in the channel of its kind, which alerts as
// channel-kinds.ts says: prompts ask to sound through Do Not Disturb,
// which Android grants once the person gives MaxHQ Do Not Disturb access
// (see dnd.ts), and a run that waits for your review sounds without it.
// iOS has no channels.

import * as Notifications from "expo-notifications";

import type { PushKind } from "@maxhq/shared/bindings";
import { PUSH_KINDS } from "@maxhq/shared/push/push";

import { platform } from "../platform";
import { channelLook, PROMPT_CHANNEL } from "./channel-kinds";

export { PROMPT_CHANNEL, RUN_GATE_CHANNEL } from "./channel-kinds";

/** What the channel of `kind` is made with, besides its name and description. */
const channelOf = (kind: PushKind) => {
	const look = channelLook(kind);
	if (!look.loud)
		return {
			importance: Notifications.AndroidImportance.DEFAULT,
			sound: null,
			enableVibrate: false,
		};
	return {
		importance: Notifications.AndroidImportance.HIGH,
		...(look.throughDnd ? { bypassDnd: true } : {}),
	};
};

/**
 * Makes the channels, or renames them in the language now in use. Android
 * 13 and later asks for the permission only once the app has a channel,
 * so this goes first.
 */
export const makeChannels = async (): Promise<void> => {
	if (!platform.notificationChannels) return;
	await Promise.all(
		PUSH_KINDS.map(({ kind, label, detail }) =>
			Notifications.setNotificationChannelAsync(kind, {
				name: label,
				description: detail,
				...channelOf(kind),
			})
		)
	);
};

/**
 * Whether prompts sound through Do Not Disturb, as Android keeps the
 * prompts channel now, or false where there are no channels.
 */
export const promptsThroughDnd = async (): Promise<boolean> => {
	if (!platform.notificationChannels) return false;
	const channel = await Notifications.getNotificationChannelAsync(PROMPT_CHANNEL);
	return channel?.bypassDnd ?? false;
};
