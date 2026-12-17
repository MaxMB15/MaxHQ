// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import {
	agent,
	attention,
	device,
	entities,
	link,
	MIN,
	NOW,
	project,
	workspace,
} from "../test/build";
import { DEFAULT_INBOX } from "../view/inbox";
import { applySnapshot } from "../view/replica";
import { needsYou } from "../view/select";

import {
	agentEntries,
	deviceEntries,
	groupAside,
	messageGroup,
	noteEntries,
	projectEntries,
	startGroups,
} from "./entries";
import { opened, readRecent, RECENT_KEPT } from "./recent";

const settled = { ...DEFAULT_INBOX, settled: { at: NOW - MIN, by: "you" as const } };

const view = applySnapshot({
	seq: 1,
	entities: [
		...entities({
			projects: [
				{ ...project("p-mosaic", "Mosaic"), repo: "github.com/owner/mosaic" },
				project("p-comet", "Comet"),
			],
			devices: [device({ id: "dev-mac", os: "macos" }), device({ id: "dev-box" })],
			links: [
				link({ id: "box", name: "devbox", device: "dev-box" }),
				link({ id: "mac", name: "Mac", device: "dev-mac", route: { type: "local" } }),
			],
			workspaces: [
				workspace({ id: "w-mosaic", project: "p-mosaic", device: "dev-box" }),
				workspace({ id: "w-loose", device: "dev-mac" }),
				workspace({ id: "w-dispatcher", device: "dev-mac" }),
			],
			agents: [
				agent({ id: "done", workspace: "w-mosaic", inbox: settled, last_activity_at: NOW }),
				agent({ id: "older", workspace: "w-loose", last_activity_at: NOW - 9 * MIN }),
				agent({
					id: "tiles",
					title: "Tile cache",
					branch: "fix/tiles",
					workspace: "w-mosaic",
				}),
				agent({ id: "helper", parent: "tiles", workspace: "w-mosaic" }),
				agent({
					id: "asker",
					parent: "tiles",
					workspace: "w-mosaic",
					activity: { state: "needs_input", attention: "x1" },
					last_activity_at: NOW - 20 * MIN,
				}),
				agent({ id: "dispatch", workspace: "w-dispatcher" }),
			],
			attention: [attention({ id: "x1", agent: "asker" })],
		}),
		{
			entity: "project_notes",
			device: "dev-mac",
			project: "p-comet",
			notes: [
				{
					note: "n1",
					title: "Release plan",
					head: "h1",
					at: NOW,
					by: null,
					created_on: "dev-mac",
					deleted: false,
					size: 1,
				},
			],
		},
	],
});

// The same view with a dispatcher whose home is w-dispatcher.
const withDispatcher = {
	...view,
	tables: {
		...view.tables,
		dispatcher: new Map([["d", { device: "dev-mac", workspace: "w-dispatcher" }]]),
	},
} as unknown as typeof view;

describe("the palette's lists", () => {
	it("lists lead agents, the ones that need you first and the settled last, with what tells them apart", () => {
		const entries = agentEntries(withDispatcher, NOW);
		expect(entries.map((entry) => entry.title)).toEqual([
			// A sub-agent shows only while it needs you.
			"asker",
			"Tile cache",
			"older",
			"done",
		]);
		expect(entries[1]).toMatchObject({ detail: "Mosaic · devbox · fix/tiles" });
		expect(entries[2]?.detail).toBe("Mac");
		expect(entries.map((entry) => entry.hint)).toEqual([
			"Allow?",
			undefined,
			undefined,
			"Settled",
		]);
	});

	it("lists projects by name, notes with their project, and this device first", () => {
		expect(projectEntries(view).map((entry) => [entry.title, entry.detail])).toEqual([
			["Comet", ""],
			["Mosaic", "github.com/owner/mosaic"],
		]);
		expect(noteEntries(view)).toMatchObject([
			{
				title: "Release plan",
				detail: "Comet",
				target: { kind: "note", project: "p-comet", note: "n1" },
			},
		]);
		expect(deviceEntries(view).map((entry) => entry.title)).toEqual(["Mac", "devbox"]);
	});
});

describe("what the palette opens with", () => {
	const command = (key: string, common: boolean) => ({
		key,
		title: key,
		detail: "",
		terms: [],
		common,
		target: { kind: "command" as const, run: () => {} },
	});
	const sources = [
		{ id: "agent" as const, entries: agentEntries(view, NOW) },
		{ id: "command" as const, entries: [command("often", true), command("rare", false)] },
	];

	it("shows who needs you, then the ones opened last without the one in view, then the commands", () => {
		const groups = startGroups(sources, {
			waiting: needsYou(view, NOW),
			recent: ["tiles", "asker", "gone", "done", "older"],
			current: "tiles",
		});
		expect(groups.map((group) => [group.id, ...group.entries.map((e) => e.title)])).toEqual([
			["needs", "asker"],
			["recent", "done", "older"],
			["command", "often"],
		]);
	});

	it("leaves out a group with nothing in it", () => {
		const groups = startGroups(sources, { waiting: [], recent: [], current: null });
		expect(groups.map((group) => group.id)).toEqual(["command"]);
	});
});

describe("the agents opened last", () => {
	it("moves an agent to the front, and counts a sub-agent as its lead", () => {
		expect(opened(["older", "tiles"], view, "done")).toEqual(["done", "older", "tiles"]);
		expect(opened(["older", "tiles"], view, "helper")).toEqual(["tiles", "older"]);
		const many = Array.from({ length: RECENT_KEPT }, (_, at) => `a${at}`);
		expect(opened(many, view, "done")).toHaveLength(RECENT_KEPT);
	});

	it("reads only a list of names", () => {
		expect(readRecent('["a", 1, "b"]')).toEqual(["a", "b"]);
		expect(readRecent('{"a": 1}')).toEqual([]);
		expect(readRecent("not json")).toEqual([]);
		expect(readRecent(null)).toEqual([]);
	});
});

describe("the messages a search found", () => {
	const hit = {
		agent: "tiles",
		item: "m1",
		at: NOW - 3 * MIN,
		by: "user" as const,
		fit: "words" as const,
		excerpt: [
			{ text: "Cache the ", hit: false },
			{ text: "tiles", hit: true },
		],
		text: "tiles",
		position: 10,
	};

	it("show under the agent they're in, with where and when it was", () => {
		const group = messageGroup(view, [hit, { ...hit, by: "agent", at: null, item: "m2" }], NOW);
		expect(group).toMatchObject({
			id: "message",
			total: 2,
			entries: [
				{
					title: "Tile cache",
					detail: "Mosaic · devbox · fix/tiles",
					hint: "3m",
					excerpt: [{ text: "You: ", hit: false }, ...hit.excerpt],
					target: {
						kind: "message",
						agent: "tiles",
						item: "m1",
						text: "tiles",
						position: 10,
					},
				},
				{ hint: undefined, excerpt: hit.excerpt },
			],
		});
	});

	it("leave out an agent the app doesn't list", () => {
		expect(messageGroup(view, [{ ...hit, agent: "gone" }], NOW)).toBeNull();
	});
});

describe("what a heading says about the rest", () => {
	const group = (shown: number, total: number) => ({
		entries: projectEntries(view).slice(0, shown),
		total,
	});

	it("counts the ones it leaves out, and says nothing when there are none", () => {
		expect(groupAside(group(2, 2))).toBeNull();
		expect(groupAside(group(2, 9))).toBe("First 2 of 9");
		expect(groupAside(group(2, 2), true)).toBe("First 2, and more match");
	});
});
