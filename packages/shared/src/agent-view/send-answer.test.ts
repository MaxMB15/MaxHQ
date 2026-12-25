// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AttentionEvent, LinkState } from "../bindings";
import { LINK_PATIENCE_MS, RETRY_MS } from "../data/patience";
import type { ActionResult } from "../data/source";
import { agent, attention, entities, link, NOW, workspace } from "../test/build";
import { applySnapshot } from "../view/replica";
import { createViewStore } from "../view/store";

import { isLate } from "./answer";
import { answerWaitsFor, requestChanged, sendAnswer } from "./send-answer";

const ALLOW = { type: "option", id: "allow" } as const;
const DONE: ActionResult = { status: "ok", data: { status: "done" } };
const DOWN: ActionResult = { status: "error", error: { kind: "not_connected", device: "devbox" } };
const DIALING: LinkState = { state: "connecting", step: "dialing", attempt: 1 };

const viewOf = (asked: Partial<AttentionEvent> | null, state?: LinkState) =>
	applySnapshot({
		seq: 1,
		entities: entities({
			links: [link({ id: "devbox", ...(state ? { state } : {}) })],
			workspaces: [workspace({ id: "w1", device: "dev-devbox" })],
			agents: [agent({ id: "a", activity: { state: "needs_input", attention: "p1" } })],
			attention: asked ? [attention({ id: "p1", agent: "a", ...asked })] : [],
		}),
	});

const start = () => {
	const store = createViewStore();
	store.setState({ view: viewOf({}, DIALING) });
	const answer = vi.fn(async (): Promise<ActionResult> => DOWN);
	return { store, answer };
};

beforeEach(() => {
	vi.useFakeTimers();
});
afterEach(() => {
	vi.useRealTimers();
});

describe("sendAnswer", () => {
	it("waits for the link after the app opens, then answers once", async () => {
		const { store, answer } = start();
		const sent = sendAnswer(store, { answer }, "p1", ALLOW);
		await vi.advanceTimersByTimeAsync(RETRY_MS);
		answer.mockResolvedValue(DONE);
		await vi.advanceTimersByTimeAsync(RETRY_MS);
		expect(await sent).toEqual(DONE);
		const calls = answer.mock.calls.length;
		await vi.advanceTimersByTimeAsync(LINK_PATIENCE_MS);
		expect(answer).toHaveBeenCalledTimes(calls);
		expect(answer).toHaveBeenLastCalledWith("p1", ALLOW, [], "a");
	});

	it("doesn't answer a request that asks something else by then", async () => {
		const { store, answer } = start();
		const sent = sendAnswer(store, { answer }, "p1", ALLOW);
		await vi.advanceTimersByTimeAsync(0);
		answer.mockResolvedValue(DONE);
		store.setState({ view: viewOf({ summary: "Run rm -rf build" }) });
		await vi.advanceTimersByTimeAsync(RETRY_MS);
		expect(await sent).toEqual({
			status: "error",
			error: { kind: "failed", message: requestChanged() },
		});
		expect(answer).toHaveBeenCalledTimes(1);
	});

	it("names the agent of a request that went meanwhile, so its device says it's over", async () => {
		const { store, answer } = start();
		const sent = sendAnswer(store, { answer }, "p1", ALLOW);
		await vi.advanceTimersByTimeAsync(0);
		store.setState({ view: viewOf(null) });
		answer.mockResolvedValue({
			status: "ok",
			data: { status: "refused", reason: "The device no longer has this request" },
		});
		await vi.advanceTimersByTimeAsync(RETRY_MS);
		expect(isLate(await sent)).toBe(true);
		expect(answer).toHaveBeenLastCalledWith("p1", ALLOW, [], "a");
	});

	it("stops waiting when it's told to", async () => {
		const { store, answer } = start();
		expect(await sendAnswer(store, { answer }, "p1", ALLOW, { stop: () => true })).toEqual(
			DOWN
		);
		expect(answer).toHaveBeenCalledTimes(1);
	});
});

describe("answerWaitsFor", () => {
	it("names the device while its link is down", () => {
		expect(answerWaitsFor(viewOf({}, DIALING), "p1")).toBe("devbox");
		expect(answerWaitsFor(viewOf({}, { state: "connected", since: NOW }), "p1")).toBeNull();
		expect(answerWaitsFor(viewOf(null, DIALING), "p1", "a")).toBe("devbox");
	});
});
