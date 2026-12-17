// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it, vi } from "vitest";

import { mockFolders } from "../data/mock-folders";
import { MAC } from "../data/mock-view";
import { inCheckout } from "./checkout";
import type { FolderCalls } from "./requests";

const HOME = "/Users/me";
const REPO = `${HOME}/Code/Github/Multi/Comet`;
const at = (path: string) => ({ device: MAC, path });

describe("inCheckout", () => {
	it("finds a checkout at the folder and above it", async () => {
		expect(await inCheckout(mockFolders(), at(REPO))).toBe(true);
		expect(await inCheckout(mockFolders(), at(`${REPO}/src/player`))).toBe(true);
	});

	it("finds none in a plain folder, and looks no higher than home", async () => {
		const calls = mockFolders();
		const list = vi.spyOn(calls, "listFolder");
		expect(await inCheckout(calls, at(`${HOME}/Code/scratch`))).toBe(false);
		expect(list.mock.calls.map(([, path]) => path)).toEqual([`${HOME}/Code`, HOME, "/Users"]);
		expect(await inCheckout(calls, at("/"))).toBe(false);
	});

	it("can't say when a listing fails or may have left the folder out", async () => {
		const failing: FolderCalls["listFolder"] = () => Promise.reject(new Error("gone"));
		expect(await inCheckout({ listFolder: failing }, at(REPO))).toBeNull();
		const cut: FolderCalls["listFolder"] = async (_device, path) => ({
			status: "ok",
			data: {
				status: "listed",
				listing: { path, home: HOME, exists: true, entries: [], truncated: true },
			},
		});
		expect(await inCheckout({ listFolder: cut }, at(REPO))).toBeNull();
	});
});
