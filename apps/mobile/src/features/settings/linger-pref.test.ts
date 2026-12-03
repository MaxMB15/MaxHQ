// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { beforeEach, describe, expect, it, vi } from "vitest";

import { lingerMs } from "@maxhq/shared/settings/linger";

/** The app's documents, kept in memory. */
const documents = vi.hoisted(() => new Map<string, string>());

vi.mock("expo-file-system", () => ({
	Paths: { document: "documents" },
	File: class {
		private readonly path: string;
		constructor(folder: string, name: string) {
			this.path = `${folder}/${name}`;
		}
		get exists() {
			return documents.has(this.path);
		}
		textSync() {
			return documents.get(this.path) ?? "";
		}
		write(text: string) {
			documents.set(this.path, text);
		}
	},
}));

/** The module as a fresh start of the app loads it. */
const start = () => import("./linger-pref");

const minutes = async () => (await start()).lingerPref.getState().minutes;

beforeEach(() => {
	documents.clear();
	vi.resetModules();
});

describe("the hidden conversations setting on this phone", () => {
	it("waits ten minutes until you pick", async () => {
		expect(await minutes()).toBe(10);
	});

	it("keeps a pick, and reads it back after a restart", async () => {
		const { keepLinger, lingerPref } = await start();
		keepLinger(30);
		expect(lingerPref.getState().minutes).toBe(30);
		vi.resetModules();
		expect(await minutes()).toBe(30);
	});

	it("keeps hidden screens for good with Never", async () => {
		const { keepLinger, lingerPref } = await start();
		keepLinger(0);
		expect(lingerMs(lingerPref.getState().minutes)).toBeNull();
		vi.resetModules();
		expect(await minutes()).toBe(0);
	});

	it("waits the default when the file holds something else", async () => {
		documents.set("documents/hidden-linger.txt", "forever");
		expect(await minutes()).toBe(10);
	});
});
