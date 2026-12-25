// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { searchWords } from "@maxhq/shared/lib/words";

import { type Results, type SearchIndex, searchSettings } from "./find";

const INDEX: SearchIndex = {
	groups: [
		{ group: "general", label: "General" },
		{ group: "chat", label: "Chat" },
		{ group: "accounts", label: "Accounts" },
		{ group: "devices", label: "Devices" },
		{ group: "permissions", label: "Permissions" },
		{ group: "projects", label: "Projects" },
	],
	cards: [
		{ card: "appearance", group: "general", title: "Appearance", terms: ["Theme"] },
		{ card: "composer", group: "chat", title: "Composer", terms: ["Check spelling"] },
		{ card: "accounts", group: "accounts", title: "Logins", terms: ["Signed in"] },
		{ card: "grants", group: "permissions", title: "Grants", terms: ["Revoke"] },
		{ card: "app-keys", group: "permissions", title: "App keys", terms: [] },
		{ card: "projects", group: "projects", title: "Projects", terms: [] },
	],
	details: [
		{
			key: "claude",
			group: "accounts",
			place: { kind: "login", login: "claude" },
			title: "Claude",
			terms: ["Setup token"],
		},
		{
			key: "p-app",
			group: "projects",
			place: { kind: "project", project: "p-app" },
			title: "example-app",
			terms: ["Resume after a restart"],
		},
		{
			key: "p-app",
			group: "projects",
			place: { kind: "project", project: "p-app", tab: "skills" },
			title: "example-app",
			terms: ["Skills"],
		},
		{
			key: "local-models",
			group: "views",
			place: { kind: "local-models" },
			title: "Local models",
			terms: ["Ollama"],
		},
	],
	devices: [
		{
			device: "dev-mac",
			name: "Home Mac",
			cards: [
				{ id: "limits", title: "Usage limits", terms: ["Snooze at the limit"] },
				{ id: "agent-memory", title: "Memory", terms: ["Memory mode"] },
			],
		},
		{
			device: "dev-devbox",
			name: "devbox",
			cards: [
				{ id: "limits", title: "Usage limits", terms: ["Snooze at the limit"] },
				{ id: "agent-memory", title: "Memory", terms: ["Memory mode"] },
				{ id: "workspaces", title: "New workspaces", terms: ["Storage pool"] },
			],
		},
	],
};

const search = (query: string, device: string | null = null): Results =>
	searchSettings(INDEX, searchWords(query), device)!;

describe("searching settings", () => {
	it("finds nothing to show with no words", () => {
		expect(searchSettings(INDEX, [], null)).toBeNull();
	});

	it("finds a card by what's on it, and says what", () => {
		const { hits, groups } = search("spelling");
		expect(hits).toMatchObject([{ group: "chat", place: { kind: "page", at: "composer" } }]);
		expect(hits[0]!.found.term).toEqual([
			{ text: "Check ", hit: false },
			{ text: "spelling", hit: true },
		]);
		expect(hits[0]!.found.label).toBe("Check spelling");
		expect([...groups]).toEqual(["chat"]);
	});

	it("finds every card of a group by the group's name", () => {
		const { hits, groups } = search("permissions");
		expect(hits.map((hit) => hit.key)).toEqual(["grants", "app-keys"]);
		expect([...groups]).toEqual(["permissions"]);
	});

	it("finds a login by its terms", () => {
		expect(search("setup token").hits).toMatchObject([
			{ group: "accounts", place: { kind: "login", login: "claude" } },
		]);
	});

	it("opens a project on the tab that has the words", () => {
		expect(search("skills").hits).toMatchObject([
			{ place: { kind: "project", project: "p-app", tab: "skills" } },
		]);
	});

	it("puts views of their own last", () => {
		const { hits, groups } = search("m");
		expect(hits.at(-1)).toMatchObject({ group: "views", place: { kind: "local-models" } });
		expect([...groups].at(-1)).toBe("views");
	});
});

describe("a device's card", () => {
	it("is found once, on the device you're looking at", () => {
		expect(search("snooze").hits).toMatchObject([
			{ place: { kind: "device", device: "dev-mac", card: "limits" }, on: null },
		]);
		expect(search("snooze", "dev-devbox").hits).toMatchObject([
			{ place: { kind: "device", device: "dev-devbox", card: "limits" }, on: null },
		]);
	});

	it("is found on another device when only that one has it, and says which", () => {
		expect(search("storage pool").hits).toMatchObject([
			{ place: { kind: "device", device: "dev-devbox", card: "workspaces" }, on: "devbox" },
		]);
	});

	it("is found on the device you name with it", () => {
		expect(search("devbox memory").hits).toMatchObject([
			{ place: { kind: "device", device: "dev-devbox", card: "agent-memory" }, on: "devbox" },
		]);
	});

	it("gives way to the device itself when the name alone matches", () => {
		expect(search("devbox").hits).toMatchObject([
			{ place: { kind: "device", device: "dev-devbox", card: null }, on: null },
		]);
	});

	it("isn't listed for the group's name, which finds the group", () => {
		expect(search("devices")).toEqual({ hits: [], groups: new Set(["devices"]) });
	});
});
