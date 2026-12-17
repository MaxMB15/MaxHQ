// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { ItemBody, TimelineItem } from "../bindings";
import { reply } from "../test/timeline";
import { applyUpdate, EMPTY_TIMELINE } from "./apply";
import { type ItemHead, timelineItem } from "./build";
import { lastStartedTurn, startedTurn } from "./rewind-turn";

const you = (
	id: string,
	over: Partial<ItemHead> = {},
	delivery: "sent" | "steer" | "queued" = "sent"
): TimelineItem => {
	const body: ItemBody = { kind: "user_message", text: id, attachments: [], delivery };
	return timelineItem(body, { id, turn: `turn-${id}`, ...over });
};

describe("the messages an agent can go back to", () => {
	it("are yours that started a turn", () => {
		expect(startedTurn(you("a"))).toBe("turn-a");
		expect(startedTurn(you("a", {}, "steer"))).toBeNull();
		expect(startedTurn(you("a", {}, "queued"))).toBeNull();
		expect(startedTurn(you("a", { status: "pending" }))).toBeNull();
		expect(startedTurn(you("a", { parent: "task" }))).toBeNull();
		expect(startedTurn(reply("r", 1))).toBeNull();
	});

	it("end with your last one, past a steered one and the replies", () => {
		const items = [
			you("a", { ordinal: 0 }),
			reply("r", 1),
			you("b", { ordinal: 2 }),
			you("s", { ordinal: 3 }, "steer"),
			reply("q", 4),
		];
		const open = (some: TimelineItem[]) =>
			applyUpdate(EMPTY_TIMELINE, { type: "reset", seq: 1, items: some, has_older: false });
		expect(lastStartedTurn(open(items))).toBe("turn-b");
		expect(lastStartedTurn(open([reply("r", 1)]))).toBeNull();
	});
});
