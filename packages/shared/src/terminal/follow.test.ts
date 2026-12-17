// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it, vi } from "vitest";

import { READ_RUNS_SINCE } from "../bindings";
import type { ActionResult, DataSource } from "../data/source";
import { entities, link } from "../test/build";
import { applySnapshot } from "../view/replica";

import { cardSwitches, runSwitches, shareCommand, supportsFollowing } from "./follow";

describe("following a command", () => {
	it("needs a device that lets the agent read what you sent", () => {
		const at = (protocol: number) =>
			applySnapshot({
				seq: 1,
				entities: entities({ links: [link({ id: "mac", device: "dev-mac", protocol })] }),
			});
		expect(supportsFollowing(at(READ_RUNS_SINCE), "dev-mac")).toBe(true);
		expect(supportsFollowing(at(READ_RUNS_SINCE - 1), "dev-mac")).toBe(false);
		expect(supportsFollowing(at(READ_RUNS_SINCE), "dev-other")).toBe(false);
	});

	it("switches a card until a message leaves it behind", () => {
		const open = { sealed: false, sent: false };
		const sent = { sealed: true, sent: true };
		const left = { sealed: true, sent: false };
		expect([open, sent, left].map((card) => cardSwitches(card, true))).toEqual([
			true,
			true,
			false,
		]);
		expect([open, sent, left].map((card) => cardSwitches(card, false))).toEqual([
			true,
			false,
			false,
		]);
	});

	it("switches a command that ran on its own once it went", () => {
		expect(runSwitches({ sent: true }, true)).toBe(true);
		expect(runSwitches({}, true)).toBe(false);
		expect(runSwitches({ sent: true }, false)).toBe(false);
	});

	it("says why a switch didn't go", async () => {
		const done: ActionResult = { status: "ok", data: { status: "done" } };
		const sessionShare = vi.fn<DataSource["sessionShare"]>(async () => done);
		const command = { id: 2, private: true };
		expect(await shareCommand({ sessionShare }, "a1", "card-1", command)).toBeNull();
		expect(sessionShare).toHaveBeenCalledExactlyOnceWith("a1", "card-1", 2, false);

		sessionShare.mockResolvedValueOnce({
			status: "ok",
			data: { status: "refused", reason: "Not now." },
		});
		expect(await shareCommand({ sessionShare }, "a1", "card-1", command)).toBe(
			"Couldn't change who sees the command. Not now."
		);
	});
});
