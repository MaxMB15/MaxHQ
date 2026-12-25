// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it, vi } from "vitest";

import { failureLine, failureOf, whyNot, scrub, failureFrom } from "./failure";
import type { ActionResult, CommandResult } from "./source";

const ok = (data: unknown) => ({ status: "ok", data }) as ActionResult;
const refused = (reason: string) => ok({ status: "refused", reason });
const failed = (message: string): CommandResult => ({
	status: "error",
	error: { kind: "failed", message },
});

describe("why it didn't go through", () => {
	// Each result with its reason, as a sentence, and as a note under a setting.
	const cases: [string, ActionResult | CommandResult, string, string, string][] = [
		[
			"a device that isn't connected",
			{ status: "error", error: { kind: "not_connected", device: "Mac" } },
			"Mac isn't connected",
			"Mac isn't connected.",
			"The device isn't connected, so nothing changed",
		],
		[
			"something that has gone",
			{ status: "error", error: { kind: "not_found", what: "agent a1" } },
			"Agent a1 isn't there anymore",
			"Agent a1 isn't there anymore.",
			"Agent a1 isn't there anymore.",
		],
		[
			"an error",
			failed("couldn't open the socket"),
			"Couldn't open the socket",
			"couldn't open the socket",
			"couldn't open the socket",
		],
		[
			"a refusal of more than one sentence",
			refused("OpenAI couldn't finish the sign-in. Try again."),
			"OpenAI couldn't finish the sign-in. Try again",
			"OpenAI couldn't finish the sign-in. Try again.",
			"OpenAI couldn't finish the sign-in. Try again.",
		],
		[
			"an agent maxd doesn't have",
			ok({ status: "unknown_agent" }),
			"MaxHQ no longer knows this agent",
			"MaxHQ no longer knows this agent.",
			"MaxHQ no longer knows this agent.",
		],
		[
			"a refusal without a reason",
			refused(""),
			"",
			"It didn't go through.",
			"It didn't go through.",
		],
		[
			"an error without words",
			failed(""),
			"",
			"It didn't go through.",
			"It didn't go through.",
		],
	];

	it.each(cases)("reads %s", (_, result, reason, line, note) => {
		expect(whyNot(result)).toBe(reason);
		expect(failureLine(result)).toBe(line);
		expect(failureOf(result)).toBe(note);
	});

	it.each([
		["a command with nothing to say", ok(null)],
		["an action that's done", ok({ status: "done" })],
		["one that started an agent", ok({ status: "started", agent: "a1" })],
		["a worktree that stayed", ok({ status: "worktree_kept", reason: "It has changes" })],
		["an answer another device gave first", ok({ status: "answered_elsewhere", at: 1 })],
		["an outcome from a newer maxd", ok({ status: "unknown" })],
	])("takes %s as gone through", (_, result) => {
		expect(whyNot(result)).toBeNull();
		expect(failureLine(result)).toBeNull();
		expect(failureOf(result)).toBeNull();
	});
});

describe("failureFrom", () => {
	it("gives null when the call went through", async () => {
		await expect(failureFrom(async () => ok({ status: "done" }))).resolves.toBeNull();
	});

	it("gives the reason when it was refused or threw", async () => {
		await expect(failureFrom(async () => refused("it has gone"))).resolves.toBe("It has gone.");
		await expect(failureFrom(() => Promise.reject(new Error("No link")))).resolves.toBe(
			"No link"
		);
		await expect(failureFrom(() => Promise.reject(new Error("")))).resolves.toBe(
			"It didn't go through."
		);
		await expect(failureFrom(() => Promise.reject("No socket"))).resolves.toBe("No socket");
		await expect(failureFrom(() => Promise.reject({ code: 1 }))).resolves.toBe(
			"It didn't go through."
		);
	});

	it("takes the words of the page that asks", async () => {
		const thrown = vi.fn(() => "Try again.");
		const lost = new Error("No link");
		await expect(failureFrom(() => Promise.reject(lost), thrown)).resolves.toBe("Try again.");
		expect(thrown).toHaveBeenCalledWith("No link", lost);
		await expect(
			failureFrom(async () => refused("not today"), thrown, failureOf)
		).resolves.toBe("not today");
	});
});

describe("scrub", () => {
	it("takes every copy of a secret out, and leaves the text alone without one", () => {
		expect(scrub("bad key abc: abc", "abc")).toBe("bad key <secret>: <secret>");
		expect(scrub("bad key abc", "")).toBe("bad key abc");
	});
});
