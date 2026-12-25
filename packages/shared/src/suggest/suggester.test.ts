// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentId, ItemId, ModelTurn } from "../bindings";
import { restOf } from "./fit";
import {
	createSuggester,
	forgetSuggestions,
	type LastReply,
	type RunModel,
	type Suggester,
} from "./suggester";

const AGENT = "agent-1" as AgentId;
const OTHER = "agent-2" as AgentId;

const reply = (id: string, text = "All tests pass. Should I push the work to dev?"): LastReply => ({
	id: id as ItemId,
	text,
});

/** A model that answers when told to, with a list of what it was asked. */
const model = () => {
	const asked: {
		turns: readonly ModelTurn[];
		stopped: boolean;
		answer: (text: string | null) => void;
	}[] = [];
	const run = vi.fn<RunModel>((turns) => {
		let answer: (text: string | null) => void = () => {};
		const text = new Promise<string | null>((resolve) => (answer = resolve));
		const one = { turns, stopped: false, answer };
		asked.push(one);
		return { answer: text, stop: () => void (one.stopped = true) };
	});
	return {
		run,
		asked,
		answer: async (text: string | null) => {
			asked.at(-1)?.answer(text);
			await vi.advanceTimersByTimeAsync(0);
		},
	};
};

/** What's left to show after `typed`. */
const left = ({ shown }: Suggester, typed = ""): string | null => {
	const suggestion = shown.getState();
	return suggestion && restOf(suggestion, typed);
};

const make = (run: RunModel, agent = AGENT) => createSuggester(agent, run, () => 1500);

describe("createSuggester", () => {
	beforeEach(() => void vi.useFakeTimers());
	afterEach(() => {
		forgetSuggestions();
		vi.useRealTimers();
	});

	it("asks once when a turn ends and keeps the answer for the agent", async () => {
		const { run, asked, answer } = model();
		const first = make(run);
		first.update({ reply: reply("1"), typed: "" });
		expect(first.shown.getState()).toBeNull();
		await answer("yes, push the work to dev");
		expect(left(first)).toBe("yes, push the work to dev");
		first.dispose();
		// It ended by itself, so there was nothing to stop.
		expect(asked[0]?.stopped).toBe(false);

		// Back at the agent later, with nothing new said.
		const again = make(run);
		again.update({ reply: reply("1"), typed: "" });
		expect(left(again)).toBe("yes, push the work to dev");
		expect(run).toHaveBeenCalledTimes(1);
	});

	it("keeps the rest while you type along, without asking again", async () => {
		const { run, answer } = model();
		const composer = make(run);
		composer.update({ reply: reply("1"), typed: "" });
		await answer("yes, push the work to dev");
		composer.update({ reply: reply("1"), typed: "Yes, push" });
		expect(left(composer, "Yes, push")).toBe(" the work to dev");
		await vi.advanceTimersByTimeAsync(5000);
		expect(run).toHaveBeenCalledTimes(1);
	});

	it("asks again only after a pause, with the words you typed", async () => {
		const { run, asked, answer } = model();
		const composer = make(run);
		composer.update({ reply: reply("1"), typed: "" });
		await answer("yes, push the work to dev");
		for (const typed of ["n", "no", "no,"]) {
			composer.update({ reply: reply("1"), typed });
			await vi.advanceTimersByTimeAsync(1000);
		}
		expect(composer.shown.getState()).toBeNull();
		expect(run).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(500);
		expect(run).toHaveBeenCalledTimes(2);
		expect(asked[1]?.turns.at(-1)).toEqual({ role: "assistant", content: "no," });
		await answer(" not to dev");
		expect(left(composer, "no,")).toBe(" not to dev");
	});

	it("doesn't ask twice for the same words, even when there was nothing to show", async () => {
		const { run, answer } = model();
		const composer = make(run);
		composer.update({ reply: reply("1"), typed: "" });
		await answer("-");
		expect(composer.shown.getState()).toBeNull();
		composer.update({ reply: reply("1"), typed: "h" });
		composer.update({ reply: reply("1"), typed: "" });
		await vi.advanceTimersByTimeAsync(5000);
		expect(run).toHaveBeenCalledTimes(1);
	});

	it("drops an answer that comes after you typed on, and stops the request", async () => {
		const { run, asked } = model();
		const composer = make(run);
		composer.update({ reply: reply("1"), typed: "" });
		composer.update({ reply: reply("1"), typed: "w" });
		expect(asked[0]?.stopped).toBe(true);
		asked[0]?.answer("yes, push the work to dev");
		await vi.advanceTimersByTimeAsync(0);
		composer.update({ reply: reply("1"), typed: "" });
		expect(composer.shown.getState()).toBeNull();
		expect(run).toHaveBeenCalledTimes(2);
	});

	it("runs one request at a time, the newest", () => {
		const { run, asked } = model();
		make(run).update({ reply: reply("1"), typed: "" });
		make(run, OTHER).update({ reply: reply("2"), typed: "" });
		expect(asked.map(({ stopped }) => stopped)).toEqual([true, false]);
	});

	it("asks nothing for a reply that asks nothing", () => {
		const { run } = model();
		const composer = make(run);
		composer.update({ reply: reply("1", "Done. It's all pushed."), typed: "" });
		expect(run).not.toHaveBeenCalled();
	});

	it("asks nothing while the reply or the box doesn't take one", async () => {
		const { run } = model();
		const composer = make(run);
		composer.update({ reply: null, typed: "" });
		composer.update({ reply: reply("1"), typed: null });
		composer.update({ reply: reply("1"), typed: "first line\nsecond" });
		composer.update({ reply: reply("1"), typed: "x".repeat(300) });
		composer.update({ reply: reply("1"), typed: "/review" });
		composer.update({ reply: reply("1"), typed: "look at @sett" });
		await vi.advanceTimersByTimeAsync(5000);
		expect(run).not.toHaveBeenCalled();
	});

	it("stays hidden after Escape until the next reply", async () => {
		const { run, answer } = model();
		const composer = make(run);
		composer.update({ reply: reply("1"), typed: "" });
		await answer("yes, push the work to dev");
		composer.hide();
		expect(composer.shown.getState()).toBeNull();
		composer.update({ reply: reply("1"), typed: "yes" });
		await vi.advanceTimersByTimeAsync(5000);
		expect(composer.shown.getState()).toBeNull();
		expect(run).toHaveBeenCalledTimes(1);
		composer.update({ reply: reply("2"), typed: "" });
		await answer("yes, push the work to dev");
		expect(left(composer)).toBe("yes, push the work to dev");
	});

	it("starts over after a dispose, as when a view mounts twice", () => {
		const { run } = model();
		const composer = make(run);
		composer.update({ reply: reply("1"), typed: "" });
		composer.dispose();
		composer.update({ reply: reply("1"), typed: "" });
		expect(run).toHaveBeenCalledTimes(2);
	});

	it("may ask again after a request that couldn't run", async () => {
		const { run, answer } = model();
		const composer = make(run);
		composer.update({ reply: reply("1"), typed: "" });
		await answer(null);
		composer.update({ reply: reply("1"), typed: null });
		composer.update({ reply: reply("1"), typed: "" });
		expect(run).toHaveBeenCalledTimes(2);
	});
});
