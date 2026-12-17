// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// How often a device reads its GitLab hosts, kept with the device's
// settings since maxd acts on it, as the other per-device values are: the
// minutes between reads of a project's open merge requests, of an active
// one and of a quiet one, how many requests of each hour and minute the
// watcher leaves for you, and how often a GitLab events task's project is
// checked, without a webhook and with one. gitlab.com counts every request
// against one limit for you, your browser, glab and git over HTTPS alike.
// A `maxd` from before GitLab keeps none, and each reads as its default
// here; one from before GitLab events tasks keeps no event checks.

import {
	type DeviceId,
	type DeviceSettingChange,
	GITLAB_DEFAULTS,
	GITLAB_EVENTS_SINCE,
	GITLAB_SINCE,
	type GitlabSettings,
} from "../bindings";
import { t } from "../i18n";
import type { Option } from "../new-agent/spec";
import { minuteOptions } from "../settings/minutes";
import type { ViewState } from "../view/replica";
import { linkForDevice } from "../view/select";

/** Whether the maxd on `device` reads GitLab, so its settings and sign-ins reach it. */
export const readsGitlab = (view: ViewState, device: DeviceId): boolean => {
	const protocol = linkForDevice(view, device)?.protocol ?? null;
	return protocol !== null && protocol >= GITLAB_SINCE;
};

/** Whether the maxd on `device` runs GitLab events tasks, so their settings reach it. */
export const runsGitlabEvents = (view: ViewState, device: DeviceId): boolean => {
	const protocol = linkForDevice(view, device)?.protocol ?? null;
	return protocol !== null && protocol >= GITLAB_EVENTS_SINCE;
};

/** How a device reads GitLab, with its defaults filled in. */
export type GitlabFields = Required<GitlabSettings>;

/** The defaults, as maxd has them. */
export const DEFAULT_GITLAB_SETTINGS: GitlabFields = { ...GITLAB_DEFAULTS };

/** Settings as a device sent them, with the defaults for what's missing. */
export const filledGitlabSettings = (kept: GitlabSettings | null | undefined): GitlabFields => ({
	...DEFAULT_GITLAB_SETTINGS,
	...(kept ?? {}),
});

/** The device's settings for GitLab, with the defaults for any it leaves out. */
export const gitlabSettingsOf = (view: ViewState, device: DeviceId): GitlabFields =>
	filledGitlabSettings(view.tables.device_settings.get(device)?.gitlab);

/** Whether two sets say the same. */
export const sameGitlabSettings = (a: GitlabFields, b: GitlabFields): boolean =>
	a.list_minutes === b.list_minutes &&
	a.active_minutes === b.active_minutes &&
	a.quiet_minutes === b.quiet_minutes &&
	a.reserve_hour === b.reserve_hour &&
	a.reserve_minute === b.reserve_minute &&
	a.events_minutes === b.events_minutes &&
	a.backstop_minutes === b.backstop_minutes;

/** Whether they're the defaults, so Reset to default has nothing to do. */
export const isDefaultGitlabSettings = (settings: GitlabFields): boolean =>
	sameGitlabSettings(settings, DEFAULT_GITLAB_SETTINGS);

/** The change that sends `settings` to a device. */
export const gitlabSettingsChange = (settings: GitlabFields): DeviceSettingChange => ({
	field: "gitlab",
	value: settings,
});

// What each setting offers, as presets with a value set elsewhere beside
// them.

/**
 * The most a value set elsewhere may be, as maxd brings each into range:
 * each wait up to two hours, and each reserve up to the whole of
 * gitlab.com's window.
 */
export const GITLAB_LIMITS = { minutes: 120, reserveHour: 5000, reserveMinute: 100 } as const;

/** Minutes between reads of a project's open merge requests. */
export const LIST_PRESETS = [1, 2, 5, 10] as const;

/** Minutes between reads of an active merge request. */
export const ACTIVE_PRESETS = [1, 2, 5] as const;

/** Minutes between reads of a quiet merge request. */
export const QUIET_PRESETS = [5, 10, 15, 30, 60] as const;

/** Requests of each hour left for you, with 0 for none. */
export const RESERVE_HOUR_PRESETS = [0, 500, 1000, 2000] as const;

/** Requests of each minute left for you, with 0 for none. */
export const RESERVE_MINUTE_PRESETS = [0, 10, 20, 50] as const;

/** Minutes between checks of a GitLab events task's project without a webhook. */
export const EVENTS_PRESETS = [1, 2, 5, 15] as const;

/** Minutes between checks of such a project while its webhook delivers. */
export const BACKSTOP_PRESETS = [5, 15, 30, 60] as const;

/** A number of requests in words, such as "1,000 requests", or "None" for 0. */
export const requestsText = (requests: number): string =>
	requests === 0 ? t("None") : t("{{count, number}} request", { count: requests });

/** The presets and a value set elsewhere, as options, in order. */
const optionsOf = (
	offered: readonly number[],
	current: number,
	text: (value: number) => string
): Option[] =>
	(offered.includes(current) ? [...offered] : [...offered, current])
		.sort((a, b) => a - b)
		.map((value) => ({ value: String(value), label: text(value) }));

/** How often a project's open list is read. */
export const listOptions = (current: number): Option[] => minuteOptions(LIST_PRESETS, current);

/** How often an active merge request is read. */
export const activeOptions = (current: number): Option[] => minuteOptions(ACTIVE_PRESETS, current);

/** How often a quiet merge request is read. */
export const quietOptions = (current: number): Option[] => minuteOptions(QUIET_PRESETS, current);

/** How often a GitLab events task's project is checked without a webhook. */
export const eventsOptions = (current: number): Option[] => minuteOptions(EVENTS_PRESETS, current);

/** How often it's checked while its webhook delivers. */
export const backstopOptions = (current: number): Option[] =>
	minuteOptions(BACKSTOP_PRESETS, current);

/** How much of each hour is left for you. */
export const reserveHourOptions = (current: number): Option[] =>
	optionsOf(RESERVE_HOUR_PRESETS, current, requestsText);

/** How much of each minute is left for you. */
export const reserveMinuteOptions = (current: number): Option[] =>
	optionsOf(RESERVE_MINUTE_PRESETS, current, requestsText);

/** The labels and one-line hints for each setting, in the interface's language. */
export const GITLAB_SETTING_WORDS = {
	get group() {
		return t("GitLab");
	},
	get groupHint() {
		return t(
			"How often this device reads its GitLab merge requests. gitlab.com counts every request against one limit for you, your browser and glab."
		);
	},
	get list() {
		return t("Read open merge requests every");
	},
	get listHint() {
		return t("For each project an agent here works in.");
	},
	get active() {
		return t("Read an active merge request every");
	},
	get activeHint() {
		return t("While its agent worked in the last half hour.");
	},
	get quiet() {
		return t("Read a quiet merge request every");
	},
	get quietHint() {
		return t("Slower than GitHub's, since GitLab counts every request.");
	},
	get reserveHour() {
		return t("Leave for you each hour");
	},
	get reserveHourHint() {
		return t("Requests the watcher never spends, so GitLab keeps answering you.");
	},
	get reserveMinute() {
		return t("Leave for you each minute");
	},
	get reserveMinuteHint() {
		return t("gitlab.com allows 100 requests a minute for each person.");
	},
	get events() {
		return t("Check for events every");
	},
	get eventsHint() {
		return t("For GitLab events tasks on a project with no webhook of this device's.");
	},
	get backstop() {
		return t("Check behind a webhook every");
	},
	get backstopHint() {
		return t("While the project's webhook delivers, in case one is missed.");
	},
	get reset() {
		return t("Reset to default");
	},
};
