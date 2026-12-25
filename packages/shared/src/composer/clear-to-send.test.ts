// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { requestChanged } from "../agent-view/send-answer";
import type { AgentId, DeviceId, LinkState } from "../bindings";
import { LINK_PATIENCE_MS } from "../data/patience";
import { SYNC_GRACE_MS } from "../status/reach";
import { agent, attention, entities, link, NOW, workspace } from "../test/build";
import { applySnapshot } from "../view/replica";
import { createViewStore } from "../view/store";

import { clearToSend } from "./clear-to-send";

const A = "a" as AgentId;
const DEVBOX = "dev-devbox" as DeviceId;
const UP: LinkState = { state: "connected", since: NOW };
const DIALING: LinkState = { state: "connecting", step: "dialing", attempt: 1 };

/** The view with the agent asking `prompt`, over a link in `state`. */
const viewOf = (state: LinkState, prompt: string | null = null) =>
	applySnapshot({
		seq: 1,
		entities: entities({
			links: [link({ id: "devbox", state })],
			workspaces: [workspace({ id: "w1", device: DEVBOX })],
			agents: [
				agent({
					id: A,
					activity: prompt
						? { state: "needs_input", attention: prompt }
						: { state: "busy" },
				}),
			],
			attention: prompt ? [attention({ id: prompt, agent: A })] : [],
		}),
	});

const storeOf = (state: LinkState, prompt: string | null = null) => {
	const store = createViewStore();
	store.setState({ view: viewOf(state, prompt) });
	return store;
};

beforeEach(() => {
	vi.useFakeTimers();
});
afterEach(() => {
	vi.useRealTimers();
});

describe("clearToSend", () => {
	it("goes at once to a device that's connected", async () => {
		expect(await clearToSend(storeOf(UP, "p1"), A, DEVBOX, "interrupt")).toBeNull();
	});

	it("waits for a link that's coming up", async () => {
		const store = storeOf(DIALING);
		const clear = vi.fn();
		const waiting = clearToSend(store, A, DEVBOX, "queue").then(clear);
		await vi.advanceTimersByTimeAsync(5_000);
		expect(clear).not.toHaveBeenCalled();
		store.setState({ view: viewOf(UP) });
		await waiting;
		expect(clear).toHaveBeenCalledWith(null);
	});

	it("says the device isn't connected once its patience runs out", async () => {
		const waiting = clearToSend(storeOf(DIALING), A, DEVBOX, "queue");
		await vi.advanceTimersByTimeAsync(LINK_PATIENCE_MS);
		expect(await waiting).toBe("Couldn't send the message. devbox isn't connected.");
	});

	it("sends now past the prompt you saw, and never past another one", async () => {
		const after = async (prompt: string | null) => {
			const store = storeOf(DIALING, "p1");
			const waiting = clearToSend(store, A, DEVBOX, "interrupt");
			store.setState({ view: viewOf(UP, "p1") });
			await vi.advanceTimersByTimeAsync(SYNC_GRACE_MS / 2);
			store.setState({ view: viewOf(UP, prompt) });
			await vi.advanceTimersByTimeAsync(SYNC_GRACE_MS);
			return waiting;
		};
		expect(await after("p1")).toBeNull();
		expect(await after("p2")).toBe(requestChanged());
		expect(await after(null)).toBe(requestChanged());
	});
});
