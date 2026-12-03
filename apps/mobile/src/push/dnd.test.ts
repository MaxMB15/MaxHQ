// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { channelSettings, DND_ACCESS, dndNote } from "./dnd";

describe("DND_ACCESS", () => {
	it("opens the system's list of apps with Do Not Disturb access", () => {
		expect(DND_ACCESS).toEqual({
			action: "android.settings.NOTIFICATION_POLICY_ACCESS_SETTINGS",
			extras: [],
		});
	});
});

describe("channelSettings", () => {
	it("names the app and the channel the page is for", () => {
		expect(channelSettings("com.example.app", "needs_input")).toEqual({
			action: "android.settings.CHANNEL_NOTIFICATION_SETTINGS",
			extras: [
				{ key: "android.provider.extra.APP_PACKAGE", value: "com.example.app" },
				{ key: "android.provider.extra.CHANNEL_ID", value: "needs_input" },
			],
		});
	});
});

describe("dndNote", () => {
	it("says whether prompts sound through Do Not Disturb, or that it's checking", () => {
		expect(dndNote(true)).toMatch(/^On\./);
		expect(dndNote(false)).toMatch(/^Off\./);
		expect(dndNote(null)).toBe("Checking…");
	});
});
