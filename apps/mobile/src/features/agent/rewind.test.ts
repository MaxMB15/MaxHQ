// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import type { Agent, RewindPlan } from "@maxhq/shared/bindings";
import type { DataSource } from "@maxhq/shared/data/source";
import { createQuoteInbox } from "@maxhq/shared/pills/quote-inbox";
import { agent, entities, workspace } from "@maxhq/shared/test/build";
import { applySnapshot } from "@maxhq/shared/view/replica";
import { describe, expect, it } from "vitest";

import { sendFromBox } from "../composer/open-boxes";
import { blockedNow, takeBack } from "./rewind";

const viewOf = (activity: Agent["activity"]) =>
	applySnapshot({
		seq: 1,
		entities: entities({
			agents: [agent({ id: "a1", control: "held", activity })],
			workspaces: [workspace({ id: "w1" })],
		}),
	});

const IDLE = viewOf({ state: "idle" });
const PLAN = { text: "Fix it", attachments: [], refs: [] } as unknown as RewindPlan;

describe("taking an agent back from the phone", () => {
	it("is blocked while the agent works, or a message of yours is on its way", () => {
		expect(blockedNow(IDLE, "a1")).toBeNull();
		expect(blockedNow(viewOf({ state: "busy" }), "a1")).toMatch(/is working/);
		const sent = sendFromBox("a1");
		expect(blockedNow(IDLE, "a1")).toMatch(/still on its way/);
		expect(blockedNow(IDLE, "a2")).toBeNull();
		sent();
		expect(blockedNow(IDLE, "a1")).toBeNull();
	});

	const back = async (rewindAgent: DataSource["rewindAgent"]) => {
		const inbox = createQuoteInbox();
		const heard: unknown[] = [];
		inbox.watch("a1", () => heard.push(...inbox.take("a1")));
		const atAsk: unknown[] = [];
		const source = {
			rewindAgent: (id: string, turn: string) => {
				atAsk.push(...heard);
				return rewindAgent(id, turn);
			},
		} as unknown as DataSource;
		const refused = await takeBack(source, IDLE, "a1", "t1", PLAN, inbox);
		return { refused, heard, atAsk };
	};

	it("has the message in the box before it asks, so closing the app loses nothing", async () => {
		const { refused, heard, atAsk } = await back(async () => ({ files: null }));
		expect(refused).toBeNull();
		expect(atAsk).toEqual([{ rewound: PLAN, focus: false }]);
		expect(heard).toEqual(atAsk);
	});

	it("takes the message out again when maxd refuses, and says why", async () => {
		const { refused, heard } = await back(async () => {
			throw new Error("A message still waits for this agent.");
		});
		expect(refused).toBe("A message still waits for this agent.");
		expect(heard).toEqual([
			{ rewound: PLAN, focus: false },
			{ rewound: null, focus: false },
		]);
	});
});
