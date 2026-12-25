// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// How long the files in an agent's conversation stay on its device once the
// agent has left the sidebar: the ones you attached, and the pictures and
// pages it showed. Forever keeps them until you delete the agent. A `maxd`
// from before this setting keeps them all, and says nothing of it.

import { ATTACHMENT_DAYS_SINCE, DEFAULT_ATTACHMENT_DAYS, type DeviceId } from "../bindings";
import { t } from "../i18n";
import type { Option } from "../new-agent/spec";
import { plural } from "../status/format";
import type { ViewState } from "../view/replica";
import { linkForDevice } from "../view/select";
import { presetOptions } from "./presets";

/** The days the files stay unless a device says otherwise. */
export const DEFAULT_KEEP_DAYS: number = DEFAULT_ATTACHMENT_DAYS;

/** The days Settings offers, with 0 for forever. */
const KEEP_DAYS = [30, 60, 90, 180, 365, 0] as const;

/** Whether a device's `maxd` lets go of old files, and so has the setting. */
export const prunesAttachments = (view: ViewState, device: DeviceId): boolean => {
	const protocol = linkForDevice(view, device)?.protocol ?? null;
	return protocol !== null && protocol >= ATTACHMENT_DAYS_SINCE;
};

/** The days in words, such as "90 days", or "Forever" for 0. */
export const keepDaysText = (days: number): string =>
	days === 0 ? t("Forever") : plural(days, "day");

/** The days to pick from, Forever last, with one set elsewhere among them. */
export const keepDaysOptions = (current: number): Option[] =>
	presetOptions(KEEP_DAYS, current, keepDaysText);

/** The card's words, for the settings pages, their search and the guide. */
export const ATTACHMENT_WORDS = {
	get title() {
		return t("Files in conversations");
	},
	get hint() {
		return t("90 days by default");
	},
	get keep() {
		return t("Keep them for");
	},
	keepHint(name: string) {
		return t(
			"The files you attach, and the pictures and visuals agents show, stay on {{name}}. Agents in your sidebar always keep theirs. Once an agent has been settled for a day, its files go this long after the last one was added.",
			{ name }
		);
	},
};
