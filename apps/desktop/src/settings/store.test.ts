// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { Services } from "@/app/services";
import { shortcutListOf } from "@/shortcut-list/store";

import {
	back,
	escapeSettings,
	keepScroll,
	openSettings,
	scrollOf,
	setFold,
	settingsOf,
	showDevice,
	showDeviceCard,
	showPlace,
	showTab,
} from "./store";

// The stores only key on the window's services.
const services = () => ({}) as unknown as Services;

describe("a place in Settings", () => {
	it("shows a group from its top, or at one of its cards", () => {
		const window = services();
		openSettings(window, { kind: "page", at: "permissions" });
		expect(settingsOf(window).getState()).toMatchObject({
			open: true,
			detail: null,
			group: "permissions",
			reveal: null,
		});
		showPlace(window, { kind: "page", at: "badge" });
		expect(settingsOf(window).getState()).toMatchObject({
			group: "notifications",
			reveal: "settings-card-badge",
		});
	});

	it("shows a device on the tab of one of its cards, and keeps the tab for the next", () => {
		const window = services();
		showDeviceCard(window, "dev-devbox", "terminals");
		expect(settingsOf(window).getState()).toMatchObject({
			open: true,
			group: "devices",
			device: "dev-devbox",
			tab: "resources",
			reveal: "device-card-terminals",
		});
		showDeviceCard(window, "dev-mac", null);
		expect(settingsOf(window).getState()).toMatchObject({
			device: "dev-mac",
			tab: "resources",
			reveal: null,
		});
	});

	it("opens the fold a card sits in, and leaves the others as they are", () => {
		const window = services();
		openSettings(window, { kind: "page", at: "apns" });
		expect(settingsOf(window).getState().folds).toEqual({ apns: true });
		setFold(window, "apns", false);
		showDeviceCard(window, "dev-devbox", "history");
		expect(settingsOf(window).getState().folds).toEqual({ apns: false, resources: true });
	});

	it("opens the keyboard shortcuts in place of Settings", () => {
		const window = services();
		openSettings(window);
		openSettings(window, { kind: "shortcuts" });
		expect(settingsOf(window).getState().open).toBe(false);
		expect(shortcutListOf(window).getState().open).toBe(true);
	});
});

describe("a view of its own", () => {
	it("shows in place of the group, and Back leaves it where the group was", () => {
		const window = services();
		openSettings(window);
		keepScroll(window, 640);
		showPlace(window, { kind: "scheduled-tasks" });
		expect(settingsOf(window).getState().detail).toEqual({ kind: "scheduled-tasks" });
		back(window);
		expect(settingsOf(window).getState()).toMatchObject({ open: true, detail: null });
		expect(scrollOf(window)).toBe(640);
	});

	it("leads back to the group that lists it, when it opened from elsewhere", () => {
		const window = services();
		openSettings(window, { kind: "login", login: "github" });
		back(window);
		expect(settingsOf(window).getState()).toMatchObject({ detail: null, group: "accounts" });
	});

	it("goes back on the first Esc and closes on the second", () => {
		const window = services();
		openSettings(window, { kind: "skills" });
		expect(escapeSettings(window)).toBe(true);
		expect(settingsOf(window).getState()).toMatchObject({ open: true, detail: null });
		expect(escapeSettings(window)).toBe(false);
		expect(settingsOf(window).getState().open).toBe(false);
	});
});

describe("where Settings is scrolled", () => {
	it("stays for the same view, and starts at the top for another", () => {
		const window = services();
		openSettings(window);
		keepScroll(window, 300);
		openSettings(window);
		expect(scrollOf(window)).toBe(300);
		showTab(window, "files");
		expect(scrollOf(window)).toBe(0);
		keepScroll(window, 300);
		showDevice(window, "dev-devbox");
		expect(scrollOf(window)).toBe(300);
		escapeSettings(window);
		openSettings(window, { kind: "page", at: "accounts" });
		expect(scrollOf(window)).toBe(0);
	});
});
