// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AWAY_MS, createLinks } from "./links";

beforeEach(() => {
	vi.useFakeTimers();
});
afterEach(() => {
	vi.useRealTimers();
});

const start = () => {
	const links = createLinks();
	const told: string[] = [];
	links.follow((state) => told.push(state));
	return { links, told };
};

describe("the links while the app is off the screen", () => {
	it("close at once with nothing on its way", () => {
		const { links, told } = start();
		links.changed("background");
		links.changed("active");
		expect(told).toEqual(["background", "active"]);
	});

	it("stay for a message on its way, and close once it went", () => {
		const { links, told } = start();
		const left = vi.fn();
		const message = links.hold(left);
		const other = links.hold();
		links.changed("background");
		expect(told).toEqual(["sending"]);
		expect(left).toHaveBeenCalledTimes(1);
		other.done();
		expect(told).toEqual(["sending"]);
		message.done();
		expect(told).toEqual(["sending", "background"]);
		expect(message.cut.happened()).toBe(false);
		// It's over, so nothing is cut later.
		vi.advanceTimersByTime(AWAY_MS);
		expect(told).toEqual(["sending", "background"]);
	});

	it("cut what didn't make it, and tell it so", async () => {
		const { links, told } = start();
		const message = links.hold();
		links.changed("background");
		vi.advanceTimersByTime(AWAY_MS);
		await message.cut.when;
		expect(message.cut.happened()).toBe(true);
		expect(told).toEqual(["sending", "background"]);
		message.done();
		expect(told).toEqual(["sending", "background"]);
	});

	it("cut it on the way back when the phone stopped the app before the time was up", () => {
		const { links, told } = start();
		const message = links.hold();
		links.changed("background");
		vi.setSystemTime(Date.now() + 3_600_000);
		links.changed("active");
		expect(message.cut.happened()).toBe(true);
		expect(told).toEqual(["sending", "active"]);
	});

	it("leave it alone when you come back in time", () => {
		const { links, told } = start();
		const message = links.hold();
		links.changed("background");
		vi.advanceTimersByTime(AWAY_MS / 2);
		links.changed("active");
		vi.advanceTimersByTime(AWAY_MS);
		expect(message.cut.happened()).toBe(false);
		message.done();
		expect(told).toEqual(["sending", "active"]);
	});

	it("stay for a message when a notification's button is done with them", () => {
		const { links, told } = start();
		const tell = (state: string) => told.push(state);
		const message = links.hold();
		links.changed("background");
		links.rest(tell);
		expect(told).toEqual(["sending"]);
		message.done();
		links.rest(tell);
		expect(told).toEqual(["sending", "background", "background"]);
	});
});
