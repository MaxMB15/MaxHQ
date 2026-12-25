// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A notification the phone shows by itself, such as for an answer or a
// message that didn't go while the app was off the screen.

import * as Notifications from "expo-notifications";

import { type PushTarget, targetPayload } from "@maxhq/shared/push/push";

import { PROMPT_CHANNEL } from "./channels";

/** Shows a note at once, on Android in the prompts' channel, that opens `target`. */
export const showNote = async (target: PushTarget, title: string, body?: string): Promise<void> => {
	await Notifications.scheduleNotificationAsync({
		content: { title, ...(body ? { body } : {}), data: targetPayload(target) },
		trigger: { channelId: PROMPT_CHANNEL },
	});
};
