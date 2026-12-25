// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { zoom } from "@/native/zoom";

import {
	fittingZoom,
	INTERFACE_SIZE_KEY,
	setInterfaceSize,
	stepInterfaceSize,
	watchInterfaceSize,
} from "./interface-size";

const native = vi.hoisted(() => ({
	size: { width: 2880, height: 1800 },
	setZoom: vi.fn<(factor: number) => Promise<void>>(async () => {}),
}));

vi.mock("@tauri-apps/api/window", () => ({
	getCurrentWindow: () => ({
		innerSize: async () => native.size,
		scaleFactor: async () => 2,
	}),
}));
vi.mock("@tauri-apps/api/webview", () => ({
	getCurrentWebview: () => ({ setZoom: native.setZoom }),
}));
vi.mock("@/native/platform", async (original) => ({
	...(await original<typeof import("@/native/platform")>()),
	inApp: () => true,
	onMac: () => true,
}));

let stop = () => {};
beforeEach(() => {
	native.size = { width: 2880, height: 1800 };
	stop = watchInterfaceSize();
});
afterEach(() => {
	setInterfaceSize(100);
	stop();
	native.setZoom.mockClear();
});

const press = (key: string, code: string, over: KeyboardEventInit = {}) => {
	const event = new KeyboardEvent("keydown", {
		key,
		code,
		metaKey: true,
		cancelable: true,
		...over,
	});
	window.dispatchEvent(event);
	return event;
};

describe("the interface's size", () => {
	it("goes up, down and back by key, one step at a time, and is kept", async () => {
		press("=", "Equal");
		await vi.waitFor(() => expect(zoom()).toBe(1.1));
		// The plus as US layouts type it, and as a key of its own.
		press("+", "Equal", { shiftKey: true });
		press("+", "NumpadAdd");
		await vi.waitFor(() => expect(zoom()).toBe(1.3));
		expect(localStorage.getItem(INTERFACE_SIZE_KEY)).toBe("130");
		expect(document.documentElement.style.getPropertyValue("--zoom")).toBe("1.3");
		press("-", "Minus");
		await vi.waitFor(() => expect(zoom()).toBe(1.2));
		expect(press("0", "Digit0").defaultPrevented).toBe(true);
		await vi.waitFor(() => expect(zoom()).toBe(1));
		expect(press("-", "Minus", { metaKey: false }).defaultPrevented).toBe(false);
	});

	it("stops at either end", () => {
		setInterfaceSize(150);
		stepInterfaceSize(1);
		expect(localStorage.getItem(INTERFACE_SIZE_KEY)).toBe("150");
		setInterfaceSize(80);
		stepInterfaceSize(-1);
		expect(localStorage.getItem(INTERFACE_SIZE_KEY)).toBe("80");
	});

	it("draws no larger than leaves the layout its smallest window, and grows back", async () => {
		expect(fittingZoom(150, 1440, 900)).toBe(1.5);
		expect(fittingZoom(150, 1200, 900)).toBe(1.25);
		expect(fittingZoom(150, 1440, 660)).toBe(1.1);
		expect(fittingZoom(150, 960, 600)).toBe(1);
		// A smaller size never leaves less room, so it always holds.
		expect(fittingZoom(80, 960, 600)).toBe(0.8);

		native.size = { width: 2400, height: 1800 };
		setInterfaceSize(150);
		await vi.waitFor(() => expect(zoom()).toBe(1.25));
		native.size = { width: 2880, height: 1800 };
		window.dispatchEvent(new Event("resize"));
		await vi.waitFor(() => expect(zoom()).toBe(1.5));
	});
});
