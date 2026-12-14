// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { afterEach, describe, expect, it } from "vitest";

import { clearRequests, takeRequest } from "@/agent-view/request";
import { mockSource } from "@/data/mock-source";
import type { AttentionEvent } from "@maxhq/shared/bindings";
import { agent, attention, entities, MIN } from "@maxhq/shared/test/build";
import { createUiStore } from "@maxhq/shared/ui/store";
import { applySnapshot } from "@maxhq/shared/view/replica";
import { createViewStore } from "@maxhq/shared/view/store";

import { goToWaiting, waitingOn } from "./open-agent";
import type { Services } from "./services";

afterEach(clearRequests);

const action = (id: string, owner: string, laterUntil: number | null = null): AttentionEvent =>
	attention({
		id,
		agent: owner,
		kind: "action",
		summary: `Plug in ${id}`,
		options: [],
		created_at: Date.now() - 10 * MIN,
		action: {
			ask: {
				title: `Plug in ${id}`,
				why: "To test",
				need: "optional",
				fallback: "use the emulator",
				device: "dev-mac",
				device_name: "Mac",
			},
			clock: { alerted_at: Date.now(), later_until: laterUntil },
			item: `maxhq-action-${id}`,
		},
	});

const services = (): Services => {
	const view = createViewStore();
	view.setState({
		view: applySnapshot({
			seq: 1,
			entities: entities({
				agents: [
					agent({ id: "asks", activity: { state: "needs_input", attention: "q1" } }),
					agent({ id: "works", activity: { state: "busy" } }),
					agent({ id: "rests", activity: { state: "idle" } }),
				],
				attention: [
					attention({ id: "q1", agent: "asks", kind: "question" }),
					action("x1", "works"),
					action("x2", "rests", Date.now() + 60 * MIN),
				],
			}),
		}),
	});
	return { source: mockSource({ tick: false }), view, ui: createUiStore() };
};

describe("opening an agent at what it waits on", () => {
	it("finds its prompt, else its oldest action you haven't put off", () => {
		const s = services();
		expect(waitingOn(s, "asks")).toBe("q1");
		expect(waitingOn(s, "works")).toBe("x1");
		expect(waitingOn(s, "rests")).toBeNull();
		expect(waitingOn(s, "gone")).toBeNull();
	});

	it("asks the agent's list to go to that card, or the one a row names", () => {
		const s = services();
		goToWaiting(s, "works");
		expect(takeRequest("works")).toMatchObject({ attention: "x1" });
		goToWaiting(s, "rests");
		expect(takeRequest("rests")).toBeNull();
		goToWaiting(s, "rests", "x2");
		expect(takeRequest("rests")).toMatchObject({ attention: "x2" });
	});
});
