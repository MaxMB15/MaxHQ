// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// How long an alert about one of a device's agents that says just what the
// agent's last alert said stays quiet, on the Mac and on phones, so an
// agent that ends turn after turn the same way alerts once. A prompt that
// waits on you always alerts. Off shows every one. A `maxd` from before
// this setting doesn't report it, and the app sends it nothing.

import { DEFAULT_REPEAT_ALERT_MINUTES, type DeviceId, REPEAT_ALERT_MAX_MINUTES } from "../bindings";
import { t } from "../i18n";
import type { Option } from "../new-agent/spec";
import type { ViewState } from "../view/replica";

import { minuteOptions } from "./minutes";

/** How long a repeat stays quiet unless a device says otherwise: 10 minutes. */
export const DEFAULT_REPEAT_MINUTES: number = DEFAULT_REPEAT_ALERT_MINUTES;

/** The longest a device keeps a repeat quiet, in minutes: a day. */
export const MAX_REPEAT_MINUTES: number = REPEAT_ALERT_MAX_MINUTES;

/** The periods Settings offers, in minutes, with 0 for off. */
export const REPEAT_MINUTES = [0, 1, 5, 10, 30, 60] as const;

/** Whether a device's `maxd` keeps the setting. */
export const knowsRepeatAlerts = (view: ViewState, device: DeviceId): boolean =>
	view.tables.device_settings.get(device)?.repeat_alert_minutes !== undefined;

/** The periods to pick from, Off first. */
export const repeatAlertOptions = (current: number): Option[] =>
	minuteOptions(REPEAT_MINUTES, current).map((option) =>
		option.value === "0" ? { ...option, label: t("Off") } : option
	);

/** A period typed after Custom…, kept within what a device keeps. */
export const repeatInRange = (minutes: number): number =>
	Math.min(MAX_REPEAT_MINUTES, Math.max(0, Math.round(minutes)));

/** The card's words, for the settings page, its search and the guide. */
export const REPEAT_ALERT_WORDS = {
	get group() {
		return t("Repeated alerts");
	},
	get hint() {
		return t("10 minutes by default");
	},
	get quiet() {
		return t("Skip an alert that repeats within");
	},
	get quietHint() {
		return t(
			"An alert about an agent here that says just what its last one said doesn't show on your Mac or reach your phones again within this long. A prompt that waits on you always does."
		);
	},
	get reset() {
		return t("Reset to default");
	},
};
