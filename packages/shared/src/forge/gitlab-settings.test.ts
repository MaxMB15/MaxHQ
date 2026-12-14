// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import {
	DEFAULT_GITLAB_SETTINGS,
	filledGitlabSettings,
	GITLAB_SETTING_WORDS,
	gitlabSettingsChange,
	isDefaultGitlabSettings,
	listOptions,
	quietOptions,
	requestsText,
	reserveHourOptions,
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

	it("offer presets with the value set elsewhere, and words for each", () => {
		expect(quietOptions(10).map((option) => option.label)).toEqual([
			"5 minutes",
			"10 minutes",
			"15 minutes",
			"30 minutes",
			"1 hour",
		]);
		expect(listOptions(3).map((option) => option.value)).toEqual(["1", "2", "3", "5", "10"]);
		expect(reserveHourOptions(1000).map((option) => option.label)).toEqual([
			"None",
			"500 requests",
			"1,000 requests",
			"2,000 requests",
		]);
		expect(requestsText(1)).toBe("1 request");
		expect(GITLAB_SETTING_WORDS.quiet).toBe("Read a quiet merge request every");
		expect(GITLAB_SETTING_WORDS.reserveMinuteHint).toContain("100 requests a minute");
	});

	it("fill in what a device leaves out, and compare", () => {
		const kept = filledGitlabSettings({ quiet_minutes: 30, reserve_hour: 2000 });
		expect(kept.list_minutes).toBe(2);
		expect(sameGitlabSettings(kept, DEFAULT_GITLAB_SETTINGS)).toBe(false);
		expect(isDefaultGitlabSettings(kept)).toBe(false);
		expect(gitlabSettingsChange(kept)).toEqual({ field: "gitlab", value: kept });
	});
});
