// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { afterEach, describe, expect, it } from "vitest";

import type { AgentId } from "@maxhq/shared/bindings";

import { boxShown, openBox, openBoxes, sendFromBox, sendingBoxes } from "./open-boxes";

const A = "agent-a" as AgentId;
const B = "agent-b" as AgentId;

afterEach(() => {
	openBoxes.setState({ counts: new Map() });
	sendingBoxes.setState({ counts: new Map() });
});

describe("openBox", () => {
	it("shows a box until each one that opened it shuts", () => {
		const first = openBox(A);
		const second = openBox(A);
		expect(boxShown(A)).toBe(true);
		expect(boxShown(B)).toBe(false);
		first();
		expect(boxShown(A)).toBe(true);
		second();
		expect(boxShown(A)).toBe(false);
	});

	it("counts a shut once, however often it runs", () => {
		const first = openBox(A);
		openBox(A);
		first();
		first();
		expect(boxShown(A)).toBe(true);
	});
});

describe("sendFromBox", () => {
	const sending = (agent: AgentId) => sendingBoxes.getState().counts.has(agent);

	it("marks the agent's box as sending until each send is done, apart from shown boxes", () => {
		const first = sendFromBox(A);
		const second = sendFromBox(A);
		expect(sending(A)).toBe(true);
		expect(sending(B)).toBe(false);
		expect(boxShown(A)).toBe(false);
		first();
		first();
		expect(sending(A)).toBe(true);
		second();
		expect(sending(A)).toBe(false);
	});
});
