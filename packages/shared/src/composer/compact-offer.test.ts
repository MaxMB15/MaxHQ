// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { Account, Agent, Entity, TimelineItem } from "../bindings";
import { account, agent, entities, MIN, NOW } from "../test/build";
import { applySnapshot } from "../view/replica";

import { compactOffer, compactOfferText, OFFER_COMPACT_FROM } from "./compact-offer";

const HOUR = 60 * MIN;

/** A Claude agent idle for two hours on a conversation as large as the offer starts at. */
const cold = (over: Partial<Agent> = {}): Agent =>
	agent({
		id: "a",
		account: "acc",
		control: "held",
		activity: { state: "idle" },
		context: { used_tokens: OFFER_COMPACT_FROM, window_tokens: 1_000_000 },
		last_activity_at: NOW - 2 * HOUR,
		...over,
	});

const NAMES = ["model", "compact"];

const offer = (
	shown: Agent,
	{
		names = NAMES,
		runsOn = {},
		kinds = [],
	}: { names?: string[]; runsOn?: Partial<Account>; kinds?: TimelineItem["kind"][] } = {}
): number | null => {
	const commands: Entity = {
		entity: "agent_commands",
		agent: shown.id,
		commands: names.map((name) => ({
			name,
			description: "",
			source: "built_in",
			run: name === "model" ? "model" : "text",
		})),
	};
	const view = applySnapshot({
		seq: 1,
		entities: [
			...entities({ agents: [shown], accounts: [account({ id: "acc", ...runsOn })] }),
			commands,
		],
	});
	const items = kinds.map((kind, at) => [`i${at}`, { kind } as TimelineItem] as const);
	const timeline = { rows: items.map(([id]) => id), items: new Map(items) };
	return compactOffer(view, shown, timeline, NOW);
};

describe("the offer to compact", () => {
	it("starts at the size that earns it back, and not one token sooner", () => {
		const sized = (used_tokens: number) =>
			offer(cold({ context: { used_tokens, window_tokens: 1_000_000 } }));
		expect(sized(OFFER_COMPACT_FROM - 1)).toBeNull();
		expect(sized(OFFER_COMPACT_FROM)).toBe(OFFER_COMPACT_FROM);
		expect(offer(cold({ context: null }))).toBeNull();
		expect(compactOfferText(310_000)).toBe(
			"This conversation is 310k tokens and no longer cached. Compact first?"
		);
	});

	it("waits until Claude Code's cache is over, which it says", () => {
		const warm = (warm_until: number) =>
			offer(
				cold({
					activity: { state: "idle_cache_warm", warm_until },
					last_activity_at: NOW - 6 * MIN,
				})
			);
		expect(warm(NOW + 1)).toBeNull();
		expect(warm(NOW)).not.toBeNull();
		expect(offer(cold({ last_activity_at: NOW - 6 * MIN }))).not.toBeNull();
	});

	it("waits out the longest cache where nothing says how long it lasts", () => {
		const since = (over: Partial<Agent>) => [
			offer(cold({ ...over, last_activity_at: NOW - HOUR + 1 })) !== null,
			offer(cold({ ...over, last_activity_at: NOW - HOUR })) !== null,
		];
		expect(since({ vendor: "codex" })).toEqual([false, true]);
		// Claude Code that stopped says nothing anymore.
		expect(since({ asleep: true })).toEqual([false, true]);
		expect(since({ link: { state: "down", reason: "exited", since: NOW } })).toEqual([
			false,
			true,
		]);
	});

	it("never comes while the agent works, waits or has something for you", () => {
		const states: Agent["activity"][] = [
			{ state: "busy" },
			{ state: "busy_in_subagents" },
			{ state: "needs_input", attention: "ask" },
			{ state: "waiting_for_limit_reset", resets_at: null },
			{ state: "starting" },
			{ state: "not_accessible" },
		];
		for (const activity of states) expect(offer(cold({ activity }))).toBeNull();
	});

	it("comes only where the CLI can compact and a full read has a price", () => {
		expect(offer(cold(), { names: ["model"] })).toBeNull();
		expect(offer(cold({ vendor: "cursor" }))).toBeNull();
		expect(offer(cold({ parent: "lead" }))).toBeNull();
		expect(offer(cold(), { runsOn: { login: "model_server" } })).toBeNull();
	});

	it("isn't made for what a compaction just took out", () => {
		expect(offer(cold(), { kinds: ["assistant_message", "compaction"] })).toBeNull();
		expect(offer(cold(), { kinds: ["compaction", "turn_summary"] })).toBeNull();
		expect(offer(cold(), { kinds: ["compaction", "assistant_message"] })).not.toBeNull();
	});
});
