// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ConversationHit, ConversationSearch } from "../bindings";
import {
	CONVERSATIONS_AGAIN_MS,
	CONVERSATIONS_TYPE_MS,
	conversationNotes,
	conversationQuery,
	createConversations,
	NO_SEARCH,
	type SearchDevice,
} from "./conversations";

const hit = (item: string, fit: ConversationHit["fit"], at: number): ConversationHit => ({
	agent: "a",
	item,
	at,
	by: "agent",
	fit,
	excerpt: [{ text: item, hit: true }],
	text: item,
	position: 0,
});

const answer = (more: Partial<ConversationSearch> = {}): ConversationSearch => ({
	hits: [],
	more: false,
	unread: 0,
	left_out: 0,
	older_left_out: false,
	replaced: false,
	...more,
});

const device = (name: string, connected = true): SearchDevice => ({
	device: name,
	name,
	connected,
});

type Ask = {
	readonly device: string;
	readonly query: string;
	readonly answer: (found: ConversationSearch | null) => Promise<void>;
	readonly fail: () => Promise<void>;
};

const setup = (devices: readonly SearchDevice[]) => {
	const asks: Ask[] = [];
	const search = createConversations(
		{
			searchConversations: (device, query) =>
				new Promise((resolve, reject) => {
					const settled = () => vi.advanceTimersByTimeAsync(0).then(() => {});
					asks.push({
						device,
						query,
						answer: (found) => (resolve(found), settled()),
						fail: () => (reject(new Error("no")), settled()),
					});
				}),
		},
		() => devices
	);
	const type = (text: string) => {
		search.type(text);
		vi.advanceTimersByTime(CONVERSATIONS_TYPE_MS);
	};
	return { asks, search, type, state: () => search.store.getState() };
};

beforeEach(() => {
	vi.useFakeTimers();
});
afterEach(() => {
	vi.useRealTimers();
});

describe("the search across conversations", () => {
	it("needs three letters", () => {
		expect(conversationQuery(" lo ")).toBe("");
		expect(conversationQuery('"lo"')).toBe("");
		expect(conversationQuery(" log ")).toBe("log");
		expect(conversationQuery("a bc")).toBe("a bc");
		expect(conversationQuery("x".repeat(201))).toBe("");
	});

	it("asks once typing pauses", () => {
		const { asks, search, type } = setup([device("mac")]);
		search.type("log");
		vi.advanceTimersByTime(CONVERSATIONS_TYPE_MS - 1);
		type("login");
		expect(asks.map((ask) => ask.query)).toEqual(["login"]);
	});

	it("asks every device at once and shows each answer as it comes, best first", async () => {
		const { asks, type, state } = setup([device("mac"), device("server")]);
		type("login");
		expect(asks.map((ask) => ask.device)).toEqual(["mac", "server"]);
		expect(state()).toMatchObject({ hits: [], searching: true });
		await asks[1]!.answer(answer({ hits: [hit("s", "words", 9)] }));
		expect(state()).toMatchObject({ hits: [{ item: "s" }], searching: true });
		await asks[0]!.answer(answer({ hits: [hit("p", "phrase", 1), hit("w", "words", 20)] }));
		expect(state().hits.map((one) => one.item)).toEqual(["p", "w", "s"]);
		expect(state().searching).toBe(false);
	});

	it("says which devices couldn't answer", async () => {
		const { asks, type, state } = setup([device("mac"), device("old"), device("away", false)]);
		type("login");
		expect(asks.map((ask) => ask.device)).toEqual(["mac", "old"]);
		await asks[0]!.fail();
		await asks[1]!.answer(null);
		expect(state().searching).toBe(false);
		expect(state().missing).toEqual([
			{ name: "away", why: "offline" },
			{ name: "mac", why: "failed" },
			{ name: "old", why: "too_old" },
		]);
	});

	it("drops an answer to an older query", async () => {
		const { asks, type, state } = setup([device("mac")]);
		type("login");
		type("logout");
		await asks[0]!.answer(answer({ hits: [hit("old", "words", 1)] }));
		expect(state()).toMatchObject({ query: "logout", hits: [], searching: true });
		await asks[1]!.answer(answer({ hits: [hit("new", "words", 1)] }));
		expect(state().hits.map((one) => one.item)).toEqual(["new"]);
	});

	it("asks again while a device still reads conversations", async () => {
		const { asks, type, state } = setup([device("mac")]);
		type("login");
		await asks[0]!.answer(answer({ unread: 2 }));
		expect(state()).toMatchObject({ unread: 2, searching: false });
		await vi.advanceTimersByTimeAsync(CONVERSATIONS_AGAIN_MS);
		expect(asks).toHaveLength(2);
		await asks[1]!.answer(answer({ hits: [hit("late", "words", 1)] }));
		expect(state()).toMatchObject({ unread: 0, hits: [{ item: "late" }] });
		await vi.advanceTimersByTimeAsync(CONVERSATIONS_AGAIN_MS * 3);
		expect(asks).toHaveLength(2);
	});

	it("asks again after another window's search stopped it", async () => {
		const { asks, type, state } = setup([device("mac")]);
		type("login");
		await asks[0]!.answer(answer({ replaced: true }));
		expect(state().searching).toBe(true);
		await vi.advanceTimersByTimeAsync(CONVERSATIONS_AGAIN_MS);
		await asks[1]!.answer(answer());
		expect(state()).toMatchObject({ searching: false, missing: [] });
	});

	it("stops on every device it asked", async () => {
		const { asks, search, type, state } = setup([device("mac"), device("away", false)]);
		type("login");
		search.stop();
		expect(asks.map((ask) => [ask.device, ask.query])).toEqual([
			["mac", "login"],
			["mac", ""],
		]);
		expect(state()).toEqual(NO_SEARCH);
		search.stop();
		expect(asks).toHaveLength(2);
	});
});

describe("the lines under the messages", () => {
	it("say nothing once every conversation was searched", () => {
		expect(conversationNotes({ ...NO_SEARCH, query: "login" })).toEqual([]);
	});

	it("say what's still read and what couldn't be searched, and where", () => {
		expect(
			conversationNotes({
				...NO_SEARCH,
				query: "login",
				searching: true,
				missing: [
					{ name: "devbox", why: "offline" },
					{ name: "attic", why: "offline" },
					{ name: "old", why: "too_old" },
					{ name: "broken", why: "failed" },
				],
				unread: 1200,
				leftOut: 2,
				olderLeftOut: true,
			})
		).toEqual([
			"Searching conversations…",
			"Still reading 1,200 conversations",
			"Not connected, so not searched: devbox, attic",
			"Needs an update to search conversations: old",
			"Couldn't search conversations: broken",
			"2 conversations in containers not searched",
			"The oldest messages aren't searched",
		]);
	});
});
