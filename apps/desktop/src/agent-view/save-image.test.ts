// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { copyImageFrom, saveImageFrom } from "./save-image";

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }));

vi.mock("@tauri-apps/api/core", async (actual) => ({
	...(await actual<typeof import("@tauri-apps/api/core")>()),
	invoke: mocks.invoke,
}));

// A PNG's first bytes, which is all a test needs of one.
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_URL = `data:image/png;base64,${btoa(String.fromCharCode(...PNG))}`;

describe("saving a picture", () => {
	const app = globalThis as { isTauri?: boolean };

	beforeEach(() => {
		app.isTauri = true;
		mocks.invoke.mockReset();
	});

	afterEach(() => {
		delete app.isTauri;
		vi.unstubAllGlobals();
	});

	it("sends a data URL's bytes under the picture's name, in its format", async () => {
		mocks.invoke.mockResolvedValue({ name: "café menu.png", folder: "/Users/me/Pictures" });
		await expect(saveImageFrom(PNG_URL, "café menu.jpg")).resolves.toBe(true);
		expect(mocks.invoke).toHaveBeenCalledWith("save_image", PNG, {
			headers: { "maxhq-name": "caf%C3%A9%20menu.png" },
		});
	});

	it("reads a cached picture's bytes, and keeps its format", async () => {
		const bytes = Uint8Array.from([0xff, 0xd8, 0xff]);
		vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(bytes, { status: 200 })));
		mocks.invoke.mockResolvedValue({ name: "photo.jpg", folder: null });
		await expect(saveImageFrom("maxmedia://localhost/ab12.jpg", "photo")).resolves.toBe(true);
		expect(mocks.invoke).toHaveBeenCalledWith("save_image", bytes, {
			headers: { "maxhq-name": "photo.jpg" },
		});
	});

	it("says nothing was saved when you cancel", async () => {
		mocks.invoke.mockResolvedValue(null);
		await expect(saveImageFrom(PNG_URL, "shot.png")).resolves.toBe(false);
	});

	it("gives the reason the file didn't save", async () => {
		mocks.invoke.mockRejectedValue({ kind: "failed", message: "The disk is full." });
		await expect(saveImageFrom(PNG_URL, "shot.png")).rejects.toThrow("The disk is full.");
	});

	it("saves nothing outside the app, which has no save dialog", async () => {
		delete app.isTauri;
		await expect(saveImageFrom(PNG_URL, "shot.png")).resolves.toBe(false);
		expect(mocks.invoke).not.toHaveBeenCalled();
	});
});

describe("copying a picture", () => {
	afterEach(() => {
		Reflect.deleteProperty(navigator, "clipboard");
		vi.unstubAllGlobals();
	});

	it("starts the write during the click, and puts a PNG there as it is", async () => {
		const write = vi.fn().mockResolvedValue(undefined);
		Object.defineProperty(navigator, "clipboard", { value: { write }, configurable: true });
		const items: Record<string, Promise<Blob>>[] = [];
		vi.stubGlobal(
			"ClipboardItem",
			class {
				constructor(data: Record<string, Promise<Blob>>) {
					items.push(data);
				}
			}
		);
		const done = copyImageFrom(PNG_URL, "shot.png");
		expect(write).toHaveBeenCalledTimes(1);
		await done;
		const blob = await items[0]?.["image/png"];
		expect(new Uint8Array((await blob?.arrayBuffer()) ?? new ArrayBuffer(0))).toEqual(PNG);
	});
});
