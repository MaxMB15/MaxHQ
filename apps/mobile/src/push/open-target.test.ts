// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { pushTarget } from "@maxhq/shared/push/push";

import { channelLook, PROMPT_CHANNEL, RUN_GATE_CHANNEL } from "./channel-kinds";
import { pushOpens } from "./open-target";

const target = (thread: string, attention?: string) => {
	const read = pushTarget({ aps: { "thread-id": thread }, c: "sealed", e: attention });
	if (!read) throw new Error("not a push");
	return read;
};

describe("pushOpens", () => {
	it("opens the inbox at the card of a run that waits for your review", () => {
		expect(pushOpens(target("run-gate:gate-1"))).toEqual({ screen: "Inbox", gate: "gate-1" });
	});

	it("opens the list of the agents a device's restart cut off", () => {
		expect(pushOpens(target("restart:device-1"))).toEqual({
			screen: "Restart",
			device: "device-1",
		});
	});

	it("opens the CLIs at the device whose CLI updated", () => {
		expect(pushOpens(target("cli-update:device-1"))).toEqual({
			screen: "Clis",
			device: "device-1",
		});
	});

	it("opens the device whose disk runs short", () => {
		expect(pushOpens(target("low-disk:device-1"))).toEqual({
			screen: "Device",
			device: "device-1",
		});
	});

	it("opens the PR that new commits arrived on", () => {
		expect(pushOpens(target("merge-wait:wait-1"))).toEqual({
			screen: "MergeWait",
			wait: "wait-1",
		});
	});

	it("opens Usage for an account, and the agent at its prompt otherwise", () => {
		expect(pushOpens(target("account:acct-1"))).toEqual({ screen: "Usage" });
		expect(pushOpens(target("agent-1", "e-1"))).toEqual({
			screen: "Agent",
			agent: "agent-1",
			attention: "e-1",
		});
		expect(pushOpens(target("agent-1"))).toEqual({ screen: "Agent", agent: "agent-1" });
	});
});

describe("channelLook", () => {
	it("sounds for prompts and runs that wait, and only prompts go through Do Not Disturb", () => {
		expect(channelLook(PROMPT_CHANNEL)).toEqual({ loud: true, throughDnd: true });
		expect(channelLook(RUN_GATE_CHANNEL)).toEqual({ loud: true, throughDnd: false });
		for (const kind of ["error", "finished", "update", "limit"] as const)
			expect(channelLook(kind)).toEqual({ loud: false, throughDnd: false });
	});
});
