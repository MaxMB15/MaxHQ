// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What each of this phone's settings reads from the file a released app
// wrote, and the file it writes. The names and texts are spelled out here,
// as v1.0.0 wrote them, so a change that would lose a setting fails.

import { beforeEach, describe, expect, it, vi } from "vitest";

/** The app's documents, kept in memory, and whether the disk is full. */
const { documents, disk } = vi.hoisted(() => ({
	documents: new Map<string, string>(),
	disk: { full: false },
}));

vi.mock("expo-file-system", () => ({
	Paths: { document: "documents" },
	File: class {
		constructor(
			_folder: string,
			private readonly name: string
		) {}
		get exists() {
			return documents.has(this.name);
		}
		textSync() {
			return documents.get(this.name) ?? "";
		}
		write(text: string) {
			if (disk.full) throw new Error("No space left");
			documents.set(this.name, text);
		}
		delete() {
			documents.delete(this.name);
		}
	},
}));

vi.mock("react-native", () => ({ useColorScheme: () => "dark" }));

type Case = {
	readonly file: string;
	/** What a released app wrote, and the settings it means. */
	readonly text: string;
	readonly means: object;
	/** Changes a setting, and gives the text the file has then. */
	readonly change: () => Promise<void>;
	readonly then: string;
	readonly state: () => Promise<object>;
};

const cases: readonly Case[] = [
	{
		file: "hidden-linger.txt",
		text: "30",
		means: { minutes: 30 },
		state: async () => (await linger()).lingerPref.getState(),
		change: async () => (await linger()).keepLinger(0),
		then: "0",
	},
	{
		file: "busy-send.txt",
		text: "steer\n",
		means: { pick: "steer" },
		state: async () => (await send()).busySendPref.getState(),
		change: async () => (await send()).keepBusySend("queue"),
		then: "queue",
	},
	{
		file: "macs.json",
		text: '{"show":"one","pick":"mac-1"}',
		means: { show: "one", pick: "mac-1" },
		state: async () => (await macs()).macsPref.getState(),
		change: async () => (await macs()).keepMacsPref({ show: "together" }),
		then: '{"show":"together","pick":"mac-1"}',
	},
	{
		file: "inbox.json",
		text: '{"workingShelf":true,"snoozePresets":[{"kind":"after","minutes":30}]}',
		means: { workingShelf: true, snoozePresets: [{ kind: "after", minutes: 30 }] },
		state: async () => (await inbox()).inboxPrefs.getState(),
		change: async () => (await inbox()).keepInboxPrefs({ workingShelf: false }),
		then: '{"workingShelf":false,"snoozePresets":[{"kind":"after","minutes":30}]}',
	},
	{
		file: "prompts.json",
		text: '{"question":"violet","action":"#112233","pulseMinutes":3,"laterMinutes":[5,30],"morningHour":7}',
		means: {
			question: "violet",
			action: "#112233",
			pulseMinutes: 3,
			laterMinutes: [5, 30],
			morningHour: 7,
		},
		state: async () => (await prompts()).promptPrefs.getState(),
		// A time that isn't one falls back, as it does when it's read.
		change: async () => (await prompts()).keepPromptPrefs({ morningHour: 30 }),
		then: '{"question":"violet","action":"#112233","pulseMinutes":3,"laterMinutes":[5,30],"morningHour":9}',
	},
	{
		file: "push-kinds.json",
		text: '{"kinds":["needs_input"],"known":["needs_input","run_gate","error","finished","update","limit"]}',
		means: { token: null, kinds: ["needs_input"] },
		state: async () => (await push()).pushStore.getState(),
		change: async () => (await push()).keepKinds(["error"]),
		then: '{"kinds":["error"],"known":["needs_input","run_gate","error","finished","update","limit"]}',
	},
];

const linger = () => import("../features/settings/linger-pref");
const send = () => import("../features/agent/send-pref");
const macs = () => import("../features/macs/pref");
const inbox = () => import("../features/inbox/prefs");
const prompts = () => import("../features/attention/prompt-prefs");
const push = () => import("../push/kinds");

// The app reads each file once, so each test starts it afresh.
beforeEach(() => {
	documents.clear();
	disk.full = false;
	vi.resetModules();
	vi.restoreAllMocks();
});

describe.each(cases)("$file", ({ file, text, means, change, then, state }) => {
	it("reads what a released app wrote, and writes it the same way", async () => {
		documents.set(file, text);
		expect(await state()).toEqual(means);
		await change();
		expect(documents.get(file)).toBe(then);
	});

	it("starts from the defaults without a file it can read, and keeps a change when the disk is full", async () => {
		const fresh = await state();
		vi.resetModules();
		documents.set(file, "{not it");
		expect(await state()).toEqual(fresh);
		disk.full = true;
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		await change();
		expect(documents.get(file)).toBe("{not it");
		expect(warn).toHaveBeenCalled();
	});
});
