// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// How long before a banked Codex reset, or a Claude reset you noted, expires
// the device's `maxd` sends a notice: a row in the bell, a notification on
// the computer and a push to the phones that take usage limit pushes. The
// device that reads the account's usage sends it, so it comes while the app
// is closed. A `maxd` from before this setting doesn't report it and sends
// none.

import type { DeviceId } from "../bindings";
import { t } from "../i18n";
import type { Option } from "../new-agent/spec";
import { plural } from "../status/format";
import type { ViewState } from "../view/replica";

/** The lead time, in hours, unless a device says otherwise. */
export const DEFAULT_RESET_NOTICE_HOURS = 24;

/** The lead times Settings offers, in hours, with 0 for none. */
export const RESET_NOTICE_HOURS = [0, 1, 24, 72] as const;

/** Whether a device's `maxd` sends the notice, as its settings show. */
export const sendsResetNotices = (view: ViewState, device: DeviceId): boolean =>
	view.tables.device_settings.get(device)?.reset_notice_hours !== undefined;

/** A lead time in words, such as "1 day before", or "Off" for 0. */
const leadText = (hours: number): string => {
	if (hours === 0) return t("Off");
	const days = hours / 24;
	const time = Number.isInteger(days) ? plural(days, "day") : plural(hours, "hour");
	return t("{{time}} before", { time });
};

/**
 * The lead times to pick from, Off first. One set elsewhere that isn't
 * among them shows too, so the pick never reads as nothing.
 */
export const resetNoticeOptions = (current: number): Option[] =>
	(RESET_NOTICE_HOURS.some((hours) => hours === current)
		? [...RESET_NOTICE_HOURS]
		: [...RESET_NOTICE_HOURS, current]
	)
		.sort((a, b) => a - b)
		.map((hours) => ({ value: String(hours), label: leadText(hours) }));
