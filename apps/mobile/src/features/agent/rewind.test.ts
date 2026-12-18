// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import type { Agent, RewindPick, RewindPlan, RewoundFiles } from "@maxhq/shared/bindings";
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

	const back = async (rewindAgent: DataSource["rewindAgent"], pick?: RewindPick) => {
		const inbox = createQuoteInbox();
		const heard: unknown[] = [];
		inbox.watch("a1", () => heard.push(...inbox.take("a1")));
		const atAsk: unknown[] = [];
		const source = {
			rewindAgent: (id: string, turn: string, files?: RewindPick) => {
				atAsk.push(...heard);
				return rewindAgent(id, turn, files);
			},
		} as unknown as DataSource;
		const went = await takeBack(source, IDLE, "a1", "t1", PLAN, pick, inbox);
		return { went, heard, atAsk };
	};

	it("has the message in the box before it asks, so closing the app loses nothing", async () => {
		const { went, heard, atAsk } = await back(async () => ({ files: null }));
		expect(went).toEqual({ files: null });
		expect(atAsk).toEqual([{ rewound: PLAN, focus: false }]);
		expect(heard).toEqual(atAsk);
	});

	it("sends the files you picked, and gives what became of them", async () => {
		const files: RewoundFiles = {
			state: "done",
			put: 2,
			waiting: 0,
			left: { count: 0, files: [] },
		};
		const pick = { list: "l1", back: true, except: [3] };
		const asked: unknown[] = [];
		const { went } = await back(async (...args) => {
			asked.push(args);
			return { files };
		}, pick);
		expect(asked).toEqual([["a1", "t1", pick]]);
		expect(went).toEqual({ files });
	});

	it("takes the message out again when maxd refuses, and says why", async () => {
		const { went, heard } = await back(async () => {
			throw new Error("A message still waits for this agent.");
		});
		expect(went).toEqual({ refused: "A message still waits for this agent." });
		expect(heard).toEqual([
			{ rewound: PLAN, focus: false },
			{ rewound: null, focus: false },
		]);
	});
});
