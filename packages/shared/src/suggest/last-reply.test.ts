// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { ItemId, TimelineItem } from "../bindings";
import { EMPTY_TIMELINE } from "../timeline/apply";
import { lastReplyOf } from "./last-reply";

const state = (...items: object[]) => {
	const rows = items.map((_, at) => `i${at}` as ItemId);
	return {
		...EMPTY_TIMELINE,
		rows,
		items: new Map(rows.map((id, at) => [id, { id, ...items[at] } as TimelineItem])),
	};
};

const user = { kind: "user_message", text: "Fix it" };
const reply = (text: string, streaming = false) => ({ kind: "assistant_message", text, streaming });
const command = { kind: "command", command: "ls" };

describe("lastReplyOf", () => {
	it("gives the last finished reply, past what the agent ran after it", () => {
		expect(lastReplyOf(state(user, reply("Looking."), reply("Push it?"), command))).toEqual({
			id: "i2",
			text: "Push it?",
		});
	});

	it("gives nothing while a reply streams, once you answered, or with none", () => {
		expect(lastReplyOf(state(user, reply("Looking."), reply("Push", true)))).toBeNull();
		expect(lastReplyOf(state(reply("Push it?"), user))).toBeNull();
		expect(lastReplyOf(state(user, command))).toBeNull();
	});

	it("gives nothing while your answer waits to go", () => {
		const waits = { id: "q1", ...user, delivery: "queued" } as unknown as TimelineItem;
		const asked = state(user, reply("Push it?"));
		expect(lastReplyOf(asked)).not.toBeNull();
		expect(lastReplyOf({ ...asked, queued: [waits] })).toBeNull();
	});
});
