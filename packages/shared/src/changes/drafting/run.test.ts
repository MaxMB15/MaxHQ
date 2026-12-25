// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it, vi } from "vitest";

import { createDrafter, type DraftRun, UNREAD_MS } from "./run";

/** A field with a drafter, and runs that land when a test says so. */
const form = (typed: string) => {
	let text = typed;
	const clock = { now: 0 };
	const drafter = createDrafter(
		{ read: () => text, write: (next) => void (text = next) },
		() => clock.now
	);
	const befores: (readonly [string | null, number])[] = [];
	const stops = vi.fn();
	const start = () => {
		let land!: (text: string) => void;
		let fail!: (error: Error) => void;
		const answer = new Promise<string>((done, not) => {
			land = done;
			fail = not;
		});
		drafter.start((before, again): DraftRun => {
			befores.push([before, again]);
			return { text: answer, stop: stops };
		});
		const settled = async (act: () => void) => {
			act();
			await answer.catch(() => {});
			await Promise.resolve();
		};
		return {
			land: (draft: string) => settled(() => land(draft)),
			fail: (why: string) => settled(() => fail(new Error(why))),
		};
	};
	const type = (next: string) => {
		text = next;
		drafter.typed();
	};
	return { clock, drafter, start, type, befores, stops, text: () => text };
};

describe("createDrafter", () => {
	it("puts a draft in the field, and undo brings back what you typed", async () => {
		const { drafter, start, text } = form("fix the men");
		const run = start();
		expect(drafter.store.getState().writing).toBe(true);
		expect(text()).toBe("fix the men");
		await run.land("Keep the menu open");
		expect(text()).toBe("Keep the menu open");
		expect(drafter.store.getState()).toEqual({ writing: false, why: null, undoes: true });
		expect(drafter.undo()).toBe(true);
		expect(text()).toBe("fix the men");
		expect(drafter.undo()).toBe(false);
	});

	it("writes another on a second click, and undo still goes to your own words", async () => {
		const { drafter, start, befores, text } = form("mine");
		await start().land("First");
		await start().land("Second");
		expect(befores).toEqual([
			[null, 0],
			["First", 1],
		]);
		expect(text()).toBe("Second");
		drafter.undo();
		expect(text()).toBe("mine");
	});

	it("stops the next one too when you undo", async () => {
		const { drafter, start, text } = form("mine");
		await start().land("First");
		const next = start();
		expect(drafter.undo()).toBe(true);
		await next.land("Second");
		expect(text()).toBe("mine");
	});

	it("stops when you type, and what lands after that goes nowhere", async () => {
		const { drafter, start, type, stops, text } = form("");
		const run = start();
		type("my own");
		expect(stops).toHaveBeenCalledOnce();
		expect(drafter.store.getState().writing).toBe(false);
		await run.land("Too late");
		expect(text()).toBe("my own");
	});

	it("isn't used before you could have read it, unless you changed it", async () => {
		const { clock, drafter, start, type } = form("mine");
		expect(drafter.use()).toBe(true);
		await start().land("Draft");
		expect(drafter.use()).toBe(false);
		clock.now += UNREAD_MS;
		expect(drafter.use()).toBe(true);
		await start().land("Another");
		expect(drafter.use()).toBe(false);
		type("Another, mine");
		expect(drafter.use()).toBe(true);
	});

	it("doesn't come after the form was used", async () => {
		const { drafter, start, stops, text } = form("mine");
		const run = start();
		expect(drafter.use()).toBe(true);
		expect(stops).toHaveBeenCalledOnce();
		await run.land("Too late");
		expect(text()).toBe("mine");
	});

	it("has nothing to undo once you changed the draft", async () => {
		const { drafter, start, type, text } = form("mine");
		await start().land("Draft");
		type("Draft, and more");
		expect(drafter.store.getState().undoes).toBe(false);
		expect(drafter.undo()).toBe(false);
		expect(text()).toBe("Draft, and more");
	});

	it("keeps your words and says why when a draft fails or is empty", async () => {
		const { drafter, start, text } = form("mine");
		await start().fail("Claude Code says: limit reached");
		expect(drafter.store.getState().why).toBe("Claude Code says: limit reached");
		await start().land("");
		expect(drafter.store.getState().why).toMatch(/nothing useful/);
		expect(text()).toBe("mine");
	});
});
