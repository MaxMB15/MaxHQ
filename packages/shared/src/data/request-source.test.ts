// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it, vi } from "vitest";

import type { MoveTo, MoveWork, NewPull, OpenedPull } from "../bindings";

import { requestCalls } from "./request-source";

describe("openPull", () => {
	const pull: NewPull = {
		head: "fix/login",
		base: "main",
		title: "Fix the login",
		body: "Why.\n",
		draft: true,
	};

	it("asks once and hands back the PR, or null from an old maxd", async () => {
		const opened: OpenedPull = {
			pull: { repo: "owner/repo", number: 7 },
			url: "https://github.com/owner/repo/pull/7",
			existing: false,
			link_problem: null,
		};
		for (const data of [opened, null]) {
			const ask = vi.fn().mockResolvedValue({ status: "ok", data });
			await expect(requestCalls(ask).openPull("agent-1", pull)).resolves.toEqual(data);
			expect(ask).toHaveBeenCalledExactlyOnceWith({
				kind: "open_pull",
				agent: "agent-1",
				pull,
			});
		}
	});

	it("throws the reason when nothing opened", async () => {
		const error = { kind: "failed", message: "The branch isn't there." };
		const ask = vi.fn().mockResolvedValue({ status: "error", error });
		await expect(requestCalls(ask).openPull("agent-1", pull)).rejects.toThrow(
			"The branch isn't there"
		);
	});
});

describe("readRewind", () => {
	it("gives what going back does, or null from an old maxd, and throws a refusal", async () => {
		for (const data of [{ text: "Fix it", replies: 2 }, null]) {
			const ask = vi.fn().mockResolvedValue({ status: "ok", data });
			await expect(requestCalls(ask).readRewind("agent-1", "turn-1")).resolves.toBe(data);
			expect(ask).toHaveBeenCalledExactlyOnceWith({
				kind: "read_rewind",
				agent: "agent-1",
				turn: "turn-1",
			});
		}
		const error = { kind: "failed", message: "This agent is working." };
		const ask = vi.fn().mockResolvedValue({ status: "error", error });
		await expect(requestCalls(ask).readRewind("agent-1", "turn-1")).rejects.toThrow(
			"This agent is working"
		);
	});
});

describe("rewindAgent", () => {
	it("sends the files you picked, or none, and gives what became of them", async () => {
		const files = { list: "list-1", back: true, except: [3], also: [] };
		for (const picked of [files, undefined]) {
			const data = { files: null };
			const ask = vi.fn().mockResolvedValue({ status: "ok", data });
			await expect(requestCalls(ask).rewindAgent("agent-1", "turn-1", picked)).resolves.toBe(
				data
			);
			expect(ask).toHaveBeenCalledExactlyOnceWith({
				kind: "rewind_agent",
				agent: "agent-1",
				turn: "turn-1",
				files: picked ?? null,
			});
		}
	});
});

describe("forkAgent", () => {
	it("gives the new agent, or null from an old maxd, and throws a refusal", async () => {
		for (const data of ["agent-2", null]) {
			const ask = vi.fn().mockResolvedValue({ status: "ok", data });
			await expect(requestCalls(ask).forkAgent("agent-1", "turn-1")).resolves.toBe(data);
			expect(ask).toHaveBeenCalledExactlyOnceWith({
				kind: "fork_agent",
				agent: "agent-1",
				turn: "turn-1",
			});
		}
		const error = { kind: "failed", message: "That turn hasn't ended." };
		const ask = vi.fn().mockResolvedValue({ status: "error", error });
		await expect(requestCalls(ask).forkAgent("agent-1", "turn-1")).rejects.toThrow(
			"That turn hasn't ended"
		);
	});
});

describe("lookAtMove", () => {
	it("gives what becomes of the work, or null from an old maxd, and throws a refusal", async () => {
		const to: MoveTo = {
			device: "device-2",
			account: "account-1",
			model: null,
			place: { type: "workspace", workspace: "workspace-1" },
		};
		const work: MoveWork = { commits: 1, files: 2, ignored: 0, bytes: 1200 };
		for (const data of [work, null]) {
			const ask = vi.fn().mockResolvedValue({ status: "ok", data });
			const looked = requestCalls(ask).lookAtMove("mac", "agent-1", "device-1", to);
			await expect(looked).resolves.toEqual(data);
			expect(ask).toHaveBeenCalledExactlyOnceWith({
				kind: "look_at_move",
				device: "mac",
				agent: "agent-1",
				from: "device-1",
				to,
			});
		}
		const error = { kind: "failed", message: "devbox didn't answer." };
		const ask = vi.fn().mockResolvedValue({ status: "error", error });
		await expect(
			requestCalls(ask).lookAtMove("mac", "agent-1", "device-1", to)
		).rejects.toThrow("devbox didn't answer");
	});
});
