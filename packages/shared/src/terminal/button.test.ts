// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { Terminal } from "../bindings";
import { MIN, NOW } from "../test/build";

import { runningLabel, terminalButton } from "./button";
import type { TerminalEntity } from "./select";

const terminal = (over: Partial<Terminal> = {}): TerminalEntity => ({
	entity: "terminal",
	id: "t-1",
	agent: "agent-1",
	device: "dev-mac",
	kind: { type: "shell" },
	moved: false,
	title: "zsh",
	cwd: "~/code/example-app",
	status: { state: "running" },
	busy: false,
	password_prompt: false,
	started_at: NOW - 10 * MIN,
	cols: 120,
	rows: 32,
	...over,
});

const exited = { state: "exited", code: 0, signal: null } as const;

describe("terminalButton", () => {
	it("shows nothing while every tab waits at its prompt or has exited", () => {
		expect(terminalButton([])).toEqual({ type: "idle" });
		expect(
			terminalButton([
				terminal(),
				terminal({ id: "t-2", busy: true, title: "pnpm dev", status: exited }),
			])
		).toEqual({ type: "idle" });
	});

	it("names the first command that runs, and counts the other tabs that run one", () => {
		const tabs = [
			terminal(),
			terminal({ id: "t-2", busy: true, title: "npm run dev" }),
			terminal({ id: "t-3", busy: true, title: "pnpm test --watch" }),
		];
		expect(terminalButton(tabs.slice(0, 2))).toEqual({
			type: "running",
			command: "npm run dev",
			more: 0,
		});
		expect(terminalButton(tabs)).toEqual({ type: "running", command: "npm run dev", more: 1 });
		expect(
			terminalButton([
				terminal({ kind: { type: "run", command: "cargo build", private: false } }),
			])
		).toEqual({ type: "running", command: "cargo build", more: 0 });
	});

	it("says a tab asks for a password before it says what runs", () => {
		const tabs = [
			terminal({ busy: true, title: "npm run dev" }),
			terminal({ id: "t-2", busy: true, title: "sudo true", password_prompt: true }),
		];
		expect(terminalButton(tabs)).toEqual({ type: "password", terminal: "t-2" });
		// A tab that exited asks for nothing any more.
		expect(terminalButton([terminal({ password_prompt: true, status: exited })])).toEqual({
			type: "idle",
		});
	});
});

describe("runningLabel", () => {
	it("cuts a long command to 18 characters with an ellipsis", () => {
		expect(runningLabel("npm run dev", 0)).toBe("npm run dev");
		expect(runningLabel("pnpm --filter ./apps/desktop dev", 0)).toBe("pnpm --filter ./a…");
		expect(runningLabel("pnpm --filter ./apps/desktop dev", 0)).toHaveLength(18);
	});

	it("adds how many more tabs run a command", () => {
		expect(runningLabel("npm run dev", 1)).toBe("npm run dev +1");
		expect(runningLabel("npm run dev", 3)).toBe("npm run dev +3");
	});
});
