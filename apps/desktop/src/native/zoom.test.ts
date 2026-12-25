// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { afterEach, expect, it, vi } from "vitest";

import { setZoom, watchDevicePixel } from "./zoom";

afterEach(() => {
	vi.unstubAllGlobals();
});

const devicePixel = () => document.documentElement.style.getPropertyValue("--device-pixel");

it("tells the styles how long a pixel of the screen is, through sizes and screens", () => {
	const queries: { media: string; screen: EventTarget }[] = [];
	const matchMedia = vi.fn((media: string) => {
		const screen = new EventTarget();
		queries.push({ media, screen });
		return screen;
	});
	vi.stubGlobal("matchMedia", matchMedia);
	const show = (ratio: number) => vi.stubGlobal("devicePixelRatio", ratio);

	show(2);
	watchDevicePixel();
	expect(devicePixel()).toBe("0.5px");
	window.dispatchEvent(new Event("resize"));
	expect(matchMedia).toHaveBeenCalledTimes(1);

	// The page hears of a new size before the app notes its factor.
	show(2.5);
	window.dispatchEvent(new Event("resize"));
	expect(devicePixel()).toBe("0.4px");
	setZoom(1.25);
	expect(queries.at(-1)?.media).toBe("(resolution: 2.5dppx), (resolution: 2dppx)");

	// The window goes to a screen with one pixel to a point, at the same size.
	show(1.25);
	queries.at(-1)?.screen.dispatchEvent(new Event("change"));
	expect(devicePixel()).toBe("0.8px");
	setZoom(1);
});
