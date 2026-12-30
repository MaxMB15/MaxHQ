// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { agent } from "../test/build";
import { messageLead } from "./lead-line";

const lead = agent({ id: "lead", title: "Fix login" });
const sub = agent({ id: "sub", title: "Read the logs", parent: "lead" });
const nested = agent({ id: "nested", title: "Find the crash", parent: "sub" });
const agents = new Map([lead, sub, nested].map((each) => [each.id, each]));

describe("messageLead", () => {
	it("names the top of a sub-agent's tree, not a sub-agent between them", () => {
		expect(messageLead(agents, sub)).toEqual({ id: "lead", title: "Fix login" });
		expect(messageLead(agents, nested)).toEqual({ id: "lead", title: "Fix login" });
	});

	it("is null for a sub-agent that takes messages itself", () => {
		expect(messageLead(agents, { ...sub, takes_messages: true })).toBeNull();
	});

	it("is null for an agent that takes its own messages, or whose lead isn't known", () => {
		expect(messageLead(agents, lead)).toBeNull();
		expect(messageLead(new Map([["nested", nested]]), nested)).toBeNull();
	});
});
