// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentId, DeviceId } from "@maxhq/shared/bindings";
import { createStaging } from "@maxhq/shared/composer/staging";

import type { Picked } from "./attach";
import { createPicking, pickingOf } from "./picking";

/** A pick the test ends by hand, of one file that counts how often its copy goes. */
const pick = () => {
	const discard = vi.fn();
	const picked = { files: [{ name: "clip.mov", discard }] } as unknown as Picked;
	const { promise: going, resolve: end } = Promise.withResolvers<Picked>();
	return {
		start: () => going,
		picked,
		discard,
		comes: async () => {
			end(picked);
			await going;
		},
	};
};

beforeEach(() => {
	vi.useFakeTimers();
});
afterEach(() => {
	vi.useRealTimers();
});

describe("createPicking", () => {
	it("says it's getting something ready only once it takes a while", async () => {
		const picking = createPicking();
		const taker = vi.fn();
		picking.getState().into(taker);
		const one = pick();
		picking.getState().start(one.start);
		expect(picking.getState()).toMatchObject({ going: true, shown: false });
		vi.advanceTimersByTime(1000);
		expect(picking.getState().shown).toBe(true);
		await one.comes();
		expect(picking.getState()).toMatchObject({ going: false, shown: false });
		expect(taker.mock.calls).toEqual([[one.picked]]);
		expect(one.discard).not.toHaveBeenCalled();
	});

	it("never says so for a quick pick", async () => {
		const picking = createPicking();
		const one = pick();
		picking.getState().start(one.start);
		await one.comes();
		vi.advanceTimersByTime(5000);
		expect(picking.getState().shown).toBe(false);
	});

	it("holds what comes while the box has no screen, and hands it over once", async () => {
		const picking = createPicking();
		const [before, after] = [vi.fn(), vi.fn()];
		const one = pick();
		const leave = picking.getState().into(before);
		picking.getState().start(one.start);
		leave();
		await one.comes();
		expect(before).not.toHaveBeenCalled();
		picking.getState().into(after);
		picking.getState().into(after);
		expect(after.mock.calls).toEqual([[one.picked]]);
	});

	it("deletes what it holds once the box goes", async () => {
		const picking = createPicking();
		const one = pick();
		picking.getState().start(one.start);
		await one.comes();
		picking.getState().stop();
		expect(one.discard).toHaveBeenCalledTimes(1);
	});

	it("deletes what still comes once you stopped waiting, and takes the next pick", async () => {
		const picking = createPicking();
		const taker = vi.fn();
		picking.getState().into(taker);
		const [one, two] = [pick(), pick()];
		picking.getState().start(one.start);
		picking.getState().stop();
		expect(picking.getState().going).toBe(false);
		picking.getState().start(two.start);
		await one.comes();
		expect(one.discard).toHaveBeenCalledTimes(1);
		expect(picking.getState().going).toBe(true);
		await two.comes();
		expect(taker.mock.calls).toEqual([[two.picked]]);
	});

	it("runs one pick at a time", () => {
		const picking = createPicking();
		const second = vi.fn(pick().start);
		picking.getState().start(pick().start);
		picking.getState().start(second);
		expect(second).not.toHaveBeenCalled();
	});
});

describe("pickingOf", () => {
	it("keeps one box's picks apart from another's, for an agent and the dispatcher alike", () => {
		const files = (agent: string | null) =>
			createStaging({} as never, "mac" as DeviceId, agent as AgentId | null);
		const [agent, dispatcher] = [files("agent-1"), files(null)];
		expect(pickingOf(agent)).toBe(pickingOf(agent));
		expect(pickingOf(dispatcher)).not.toBe(pickingOf(agent));
		pickingOf(dispatcher).getState().start(pick().start);
		expect(pickingOf(agent).getState().going).toBe(false);
	});
});
