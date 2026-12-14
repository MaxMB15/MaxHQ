// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// How often a device reads its GitLab hosts, kept with the device's
// settings since maxd acts on it, as the other per-device values are: the
// minutes between reads of a project's open merge requests, of an active
// one and of a quiet one, and how many requests of each hour and minute
// the watcher leaves for you. gitlab.com counts every request against one
// limit for you, your browser, glab and git over HTTPS alike. A `maxd`
// from before GitLab keeps none, and each reads as its default here.

import {
	type DeviceId,
	type DeviceSettingChange,
	GITLAB_DEFAULTS,
	GITLAB_SINCE,
	type GitlabSettings,
} from "../bindings";
import type { ViewState } from "../view/replica";
import { linkForDevice } from "../view/select";

/** Whether the maxd on `device` reads GitLab, so its settings and sign-ins reach it. */
export const readsGitlab = (view: ViewState, device: DeviceId): boolean => {
	const protocol = linkForDevice(view, device)?.protocol ?? null;
	return protocol !== null && protocol >= GITLAB_SINCE;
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
	a.reserve_minute === b.reserve_minute;

/** Whether they're the defaults, so Reset to default has nothing to do. */
export const isDefaultGitlabSettings = (settings: GitlabFields): boolean =>
	sameGitlabSettings(settings, DEFAULT_GITLAB_SETTINGS);

/** The change that sends `settings` to a device. */
export const gitlabSettingsChange = (settings: GitlabFields): DeviceSettingChange => ({
	field: "gitlab",
	value: settings,
});
