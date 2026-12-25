// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { expect, it } from "vitest";

import { SAVED_FOR_MS } from "@maxhq/shared/composer/saved-drafts";

import { createTypedAnswers, MAX_TYPED } from "./typed";

const memory = (text: string | null = null) => {
	const held = { text };
	return {
		held,
		read: () => held.text,
		write: (next: string) => {
			held.text = next;
		},
	};
};

it("keeps each question's choice through a restart, and what you typed beside it", () => {
	const storage = memory();
	const before = createTypedAnswers(storage);
	before.type("r1", { choices: { q1: { values: ["Blue"], other: "" } } });
	before.type("r1", { choices: { q2: { values: [], other: "after lunch" } } });
	before.type("r1", { text: "too slow" });

	expect(createTypedAnswers(storage).store.getState().r1).toMatchObject({
		text: "too slow",
		choices: {
			q1: { values: ["Blue"], other: "" },
			q2: { values: [], other: "after lunch" },
		},
	});
});

it("forgets a request once it's answered, or once you take everything out again", () => {
	const storage = memory();
	const { store, type, drop } = createTypedAnswers(storage);
	type("r1", { text: "no" });
	type("r2", { note: "plugged in" });
	drop("r1");
	expect(Object.keys(store.getState())).toEqual(["r2"]);
	type("r2", { note: "" });
	expect(storage.held.text).toBe("{}");
	drop("r2");
});

it("lets the oldest go past the cap, and after 30 days", () => {
	const storage = memory();
	const clock = { now: 1_000 };
	const { store, type } = createTypedAnswers(storage, () => clock.now);
	for (let i = 0; i <= MAX_TYPED; i++) type(`r${i}`, { text: "x" });
	expect(Object.keys(store.getState())).toHaveLength(MAX_TYPED);
	expect("r0" in store.getState()).toBe(false);

	clock.now += SAVED_FOR_MS;
	expect(createTypedAnswers(storage, () => clock.now).store.getState()).toEqual({});
});

it("reads a garbled store, or an entry that isn't one, as none", () => {
	expect(createTypedAnswers(memory("not json")).store.getState()).toEqual({});
	const stored = JSON.stringify({ r1: { text: "x" }, r2: "y" });
	expect(createTypedAnswers(memory(stored)).store.getState()).toEqual({});
});
