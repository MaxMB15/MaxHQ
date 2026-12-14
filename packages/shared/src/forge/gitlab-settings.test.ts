// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import {
	DEFAULT_GITLAB_SETTINGS,
	filledGitlabSettings,
	gitlabSettingsChange,
	isDefaultGitlabSettings,
	sameGitlabSettings,
} from "./gitlab-settings";

describe("GitLab settings", () => {
	it("default to what maxd does", () => {
		expect(DEFAULT_GITLAB_SETTINGS).toEqual({
			list_minutes: 2,
			active_minutes: 2,
			quiet_minutes: 10,
			reserve_hour: 1000,
			reserve_minute: 20,
		});
		expect(filledGitlabSettings(undefined)).toEqual(DEFAULT_GITLAB_SETTINGS);
		expect(isDefaultGitlabSettings(filledGitlabSettings({ quiet_minutes: 10 }))).toBe(true);
	});

	it("fill in what a device leaves out, and compare", () => {
		const kept = filledGitlabSettings({ quiet_minutes: 30, reserve_hour: 2000 });
		expect(kept.list_minutes).toBe(2);
		expect(sameGitlabSettings(kept, DEFAULT_GITLAB_SETTINGS)).toBe(false);
		expect(isDefaultGitlabSettings(kept)).toBe(false);
		expect(gitlabSettingsChange(kept)).toEqual({ field: "gitlab", value: kept });
	});
});
