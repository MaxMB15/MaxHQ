// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { ItemBody, TimelineItem } from "../bindings";
import { applyUpdate, EMPTY_TIMELINE, type TimelineState } from "./apply";
import { type ItemHead, timelineItem, wentBack } from "./build";
import { type Forkable, forkTurnAt, lastForkTurn } from "./fork-turn";

const you = (delivery: "sent" | "steer" | "queued" = "sent"): ItemBody => ({
	kind: "user_message",
	text: "Go on.",
	attachments: [],
	refs: [],
	delivery,
});
const reply = (text = "Done.", streaming = false): ItemBody => ({
	kind: "assistant_message",
	text,
	streaming,
});
const ran: ItemBody = {
	kind: "command",
	command: "ls",
	cwd: null,
	exit_code: 0,
	output: "",
	output_truncated: false,
	background: false,
};
const moved: ItemBody = {
	kind: "handoff",
	from_vendor: "claude",
	from_model: null,
	to_vendor: "codex",
	to_model: null,
};

type Line = readonly [id: string, turn: string | null, body: ItemBody, over?: Partial<ItemHead>];

const open = (lines: readonly Line[], has_older = false): TimelineState =>
	applyUpdate(EMPTY_TIMELINE, {
		type: "reset",
		seq: 1,
		has_older,
		items: lines.map(([id, turn, body, over], ordinal): TimelineItem =>
			timelineItem(body, { id, turn, ordinal, ...over })
		),
	});

// Every row with the button, with the turn it forks after.
const buttons = (state: TimelineState, forkable: Forkable = "any") =>
	Object.fromEntries(
		state.rows.flatMap((id) => {
			const turn = forkTurnAt(state, id, forkable);
			return turn === null ? [] : [[id, turn]];
		})
	);

describe("the turn a reply forks after", () => {
	it("is on the last reply of each turn", () => {
		const state = open([
			["u1", "t1", you()],
			["r1", "t1", reply("Looking.")],
			["c1", "t1", ran],
			["r2", "t1", reply()],
			["u2", "t2", you()],
			["r3", "t2", reply()],
		]);
		expect(buttons(state)).toEqual({ r2: "t1", r3: "t2" });
		expect(lastForkTurn(state, "any")).toBe("t2");
	});

	it("is the turn of the message that started it, whatever a steered one's is", () => {
		const state = open([
			["u1", "t1", you()],
			["r1", "t1", reply("Looking.")],
			["s1", "steered", you("steer")],
			["r2", "steered", reply()],
		]);
		expect(buttons(state)).toEqual({ r2: "t1" });
	});

	it("leaves out the newest turn while it runs, and a reply still streaming in", () => {
		const state = open([
			["u1", "t1", you()],
			["r1", "t1", reply()],
			["u2", "t2", you()],
			["r2", "t2", reply()],
		]);
		expect(buttons(state, "earlier")).toEqual({ r1: "t1" });
		expect(lastForkTurn(state, "earlier")).toBe("t1");
		expect(buttons(state, "none")).toEqual({});
		expect(lastForkTurn(state, "none")).toBeNull();
		const streams = open([
			["u1", "t1", you()],
			["r1", "t1", reply()],
			["r2", "t1", reply("Al", true)],
		]);
		expect(buttons(streams)).toEqual({});
	});

	it("passes over a blank reply, one under a sub-agent and a queued message", () => {
		const state = open([
			["u1", "t1", you()],
			["r1", "t1", reply()],
			["r2", "t1", reply(" ")],
			["nested", "t1", reply(), { parent: "task" }],
			["q", null, you("queued")],
		]);
		expect(buttons(state)).toEqual({ r1: "t1" });
	});

	it("has none for a turn without a reply, and the palette takes the one before", () => {
		const state = open([
			["u1", "t1", you()],
			["r1", "t1", reply()],
			["u2", "t2", you()],
			["c1", "t2", ran],
		]);
		expect(lastForkTurn(state, "any")).toBe("t1");
	});

	it("stops where the CLI went on in a session of its own", () => {
		const lines = (over: Partial<ItemHead>, body: ItemBody = moved): Line[] => [
			["u1", "t1", you()],
			["r1", "t1", reply()],
			["break", null, body, over],
			["u2", "t2", you()],
			["r2", "t2", reply()],
		];
		expect(buttons(open(lines({})))).toEqual({ r2: "t2" });
		expect(buttons(open(lines({ status: "pending" })))).toEqual({ r2: "t2" });
		expect(buttons(open(lines({ status: "canceled" })))).toEqual({ r1: "t1", r2: "t2" });
		expect(buttons(open(lines({}, { kind: "new_session" })))).toEqual({ r2: "t2" });
		// Going back copies the session, unless the CLI had to start a new one.
		expect(buttons(open(lines({}, wentBack("copy"))))).toEqual({ r1: "t1", r2: "t2" });
		expect(buttons(open(lines({}, wentBack("summary"))))).toEqual({ r2: "t2" });
	});

	it("goes by the first turn it finds while the start hasn't loaded", () => {
		const state = open(
			[
				["c1", "t1", ran],
				["r1", "t1", reply()],
				["u2", "t2", you()],
				["r2", "t2", reply()],
			],
			true
		);
		expect(buttons(state)).toEqual({ r1: "t1", r2: "t2" });
	});

	it("still forks after a copied turn in a fork", () => {
		const state = open([
			["u1", "t1", you()],
			["r1", "t1", reply()],
			["f", null, { kind: "fork", from: "a0", title: "Fix the login" }],
		]);
		expect(buttons(state)).toEqual({ r1: "t1" });
	});
});
