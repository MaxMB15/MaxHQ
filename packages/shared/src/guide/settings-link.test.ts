// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import {
	DEVICE_CARDS,
	DEVICE_TABS,
	deviceCardPlace,
	foldOf,
	groupOf,
	PAGE_CARDS,
	SETTINGS_GROUPS,
	settingsPlace,
	tabOf,
} from "./settings-link";

const placesOf = (names: readonly string[], place: (name: string) => unknown) =>
	Object.fromEntries(names.map((name) => [name, place(name)]));

const page = (at: string) => ({ kind: "page", at });
const onDevbox = (card: string) => ({ kind: "device", device: "devbox", card });

describe("an old Settings link", () => {
	it("opens where each page from before lives now", () => {
		const now = {
			appearance: page("appearance"),
			sidebar: page("sidebar"),
			editor: page("open-in"),
			dispatcher: page("dispatcher"),
			"agent-tools": page("permissions"),
			"local-models": { kind: "local-models" },
			"scheduled-tasks": { kind: "scheduled-tasks" },
			"test-hosts": { kind: "device", device: null, card: "test-machines" },
			resources: { kind: "device", device: null, card: "idle" },
			inbox: { kind: "device", device: null, card: "settling" },
			skills: { kind: "skills" },
			notifications: page("notifications"),
			prompts: page("actions"),
			updates: page("updates"),
			phones: page("phones"),
			shortcuts: { kind: "shortcuts" },
			claude: { kind: "login", login: "claude" },
			codex: { kind: "login", login: "codex" },
			cursor: { kind: "login", login: "cursor" },
			github: { kind: "login", login: "github" },
			apns: page("apns"),
		};
		expect(placesOf(Object.keys(now), settingsPlace)).toEqual(now);
	});

	it("opens a device's tab at the card each of its old cards went to", () => {
		const now = {
			"new-agents": onDevbox("new-agents"),
			limits: onDevbox("limits"),
			placement: onDevbox("placement"),
			inbox: onDevbox("settling"),
			resources: onDevbox("idle"),
			idle: onDevbox("idle"),
			memory: onDevbox("agent-memory"),
			sleep: onDevbox("sleep"),
			terminals: onDevbox("terminals"),
			"setup-tokens": onDevbox("setup-tokens"),
			workspaces: onDevbox("workspaces"),
			library: onDevbox("library"),
			network: onDevbox("network"),
			"test-hosts": onDevbox("test-machines"),
			"other-agents": page("other-agents"),
			cursor: page("cursor-usage"),
			"app-keys": page("app-keys"),
		};
		expect(placesOf(Object.keys(now), (card) => deviceCardPlace("devbox", card))).toEqual(now);
	});
});

describe("a Settings link", () => {
	it("opens each group and card by its own name", () => {
		for (const name of [...SETTINGS_GROUPS, ...PAGE_CARDS])
			expect(settingsPlace(name)).toEqual(page(name));
		for (const card of DEVICE_CARDS) {
			expect(settingsPlace(card)).toEqual({ kind: "device", device: null, card });
			expect(deviceCardPlace("devbox", card)).toEqual(onDevbox(card));
		}
	});

	it("opens Settings where you left it for no name or one Settings doesn't know", () => {
		expect(settingsPlace(null)).toBeNull();
		expect(settingsPlace("constructor")).toBeNull();
		expect(settingsPlace("nothing")).toBeNull();
		const devbox = { kind: "device", device: "devbox", card: null };
		expect(deviceCardPlace("devbox", "nothing")).toEqual(devbox);
		expect(deviceCardPlace("devbox", "toString")).toEqual(devbox);
	});
});

describe("where a card sits", () => {
	it("gives every group and every device tab a card that shows without a fold", () => {
		const open = <Card extends (typeof PAGE_CARDS)[number] | (typeof DEVICE_CARDS)[number]>(
			cards: readonly Card[]
		) => cards.filter((card) => foldOf(card) === null);
		// The device tabs show in the Devices group.
		expect(new Set(["devices", ...open(PAGE_CARDS).map(groupOf)])).toEqual(
			new Set(SETTINGS_GROUPS)
		);
		expect(new Set(open(DEVICE_CARDS).map(tabOf))).toEqual(new Set(DEVICE_TABS));
	});
});
