// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it, vi } from "vitest";

import type { Entity } from "../bindings";
import type { DataSource } from "../data/source";
import { applySnapshot } from "../view/replica";

import { allMovesAllowed, movesAllowed, takeBackMove } from "./moves";

const right = (agent: string, to: string) => ({
	agent: { device: "mac", agent },
	to,
	at: 1,
});

const view = applySnapshot({
	seq: 1,
	entities: [
		{
			entity: "agent_controls",
			device: "mac",
			grants: [],
			moves: [right("search", "devbox"), right("notes", "devbox")],
		},
		// An older maxd sends none.
		{ entity: "agent_controls", device: "devbox", grants: [] },
	] as Entity[],
});

describe("where an agent may move without asking", () => {
	it("lists one agent's, and every agent's", () => {
		expect(movesAllowed(view, "search").map((row) => [row.home, row.right.to])).toEqual([
			["mac", "devbox"],
		]);
		expect(movesAllowed(view, "other")).toEqual([]);
		expect(allMovesAllowed(view)).toHaveLength(2);
	});

	it("takes one back at the device that keeps it, and says why it didn't go", async () => {
		const [row] = movesAllowed(view, "search");
		const take = vi.fn<DataSource["takeBackMove"]>(async () => ({
			status: "ok",
			data: { status: "done" },
		}));
		expect(await takeBackMove({ takeBackMove: take }, row!)).toBeNull();
		expect(take).toHaveBeenCalledWith("mac", { device: "mac", agent: "search" }, "devbox");
		take.mockResolvedValueOnce({
			status: "ok",
			data: { status: "refused", reason: "the disk is full" },
		});
		expect(await takeBackMove({ takeBackMove: take }, row!)).toBe(
			"Couldn't take it back. the disk is full."
		);
	});
});
