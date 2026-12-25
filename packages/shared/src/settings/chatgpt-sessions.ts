// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Whether a device shows the Codex sessions that run in the ChatGPT desktop
// app. It's on unless you turn it off, since sessions in terminals and
// editors show too. A `maxd` from before this setting doesn't report it.

import type { DeviceId } from "../bindings";
import { t } from "../i18n";
import type { ViewState } from "../view/replica";

/** Whether a device's `maxd` has the setting, as its settings show. */
export const knowsChatgptSessions = (view: ViewState, device: DeviceId): boolean =>
	view.tables.device_settings.get(device)?.chatgpt_sessions !== undefined;

/** Whether a device is one you'd run the ChatGPT desktop app on. */
export const runsChatgpt = (view: ViewState, device: DeviceId): boolean => {
	const os = view.tables.device.get(device)?.os;
	return os === "macos" || os === "windows";
};

/** The card's words, for both apps and the settings search. */
export const CHATGPT_WORDS = {
	get group() {
		return t("Sessions outside MaxHQ");
	},
	get label() {
		return t("Show project chats from the ChatGPT app");
	},
	get sub() {
		return t(
			"A chat in one of your projects shows here while the app has it open, so you can read along. Chats outside a project never show."
		);
	},
};
