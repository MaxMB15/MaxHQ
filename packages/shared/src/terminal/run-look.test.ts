// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { TerminalStatus } from "../bindings";
import { NOW } from "../test/build";

import { runLook } from "./run-look";
import type { TerminalEntity } from "./select";

const RUNNING: TerminalStatus = { state: "running" };

/** The session's terminal, while its shell runs. */
const session = (over: Partial<TerminalEntity> = {}): TerminalEntity => ({
	entity: "terminal",
	id: "session-1",
	agent: "agent-1",
	device: "dev-mac",
	kind: { type: "session" },
	moved: false,
	title: "zsh",
	cwd: "~/code/example-app",
	status: RUNNING,
	busy: true,
	marks: true,
	password_prompt: false,
	answers: true,
	started_at: NOW,
	cols: 100,
	rows: 20,
	...over,
});

describe("how a command stands", () => {
	it("runs, also once the view no longer holds its terminal", () => {
		expect(runLook(RUNNING, null, session())).toEqual({ state: "running" });
		expect(runLook(RUNNING, null, undefined)).toEqual({ state: "running" });
	});

	it("waits for a line or a password", () => {
		expect(runLook(RUNNING, null, session({ waiting: true }))).toEqual({ state: "waiting" });
		expect(runLook(RUNNING, null, session({ password_prompt: true }))).toEqual({
			state: "waiting",
		});
	});

	it("is handed over when it takes the whole screen or waits for keys", () => {
		expect(runLook(RUNNING, null, session({ full_screen: true }))).toEqual({
			state: "handoff",
			handoff: "in_terminal",
		});
		expect(runLook(RUNNING, null, session({ reads_keys: true, waiting: true }))).toEqual({
			state: "handoff",
			handoff: "keys",
		});
	});

	it("says how it ended, whatever the session's terminal does next", () => {
		const next = session({ waiting: true, full_screen: true });
		expect(runLook({ state: "exited", code: 0, signal: null }, 4200, next)).toEqual({
			state: "ended",
			text: "exit 0 · 4.2 s",
			failed: false,
		});
		expect(runLook({ state: "exited", code: 1, signal: null }, null, next)).toEqual({
			state: "ended",
			text: "exit 1",
			failed: true,
		});
		// One the session lost track of ends with no code.
		expect(runLook({ state: "exited", code: null, signal: null }, null, next)).toMatchObject({
			failed: true,
		});
		expect(
			runLook({ state: "exited", code: 130, signal: null, stopped: true }, 33_000, next)
		).toEqual({ state: "ended", text: "Stopped after 33 s", failed: false });
	});
});
