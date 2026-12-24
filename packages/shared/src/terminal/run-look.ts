// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// How a command you ran with `!` stands, for a row with room for one line of
// it: running, waiting for you, handed to the terminal, or how it ended. The
// same for a command that ran on its own and one in the agent's session.

import type { TerminalStatus } from "../bindings";

import { endedText } from "./ended";
import { type Handoff, handoffOf } from "./handoff";
import { type TerminalEntity, waitsForYou } from "./select";

/** How a command stands. */
export type RunLook =
	| { readonly state: "running" }
	/** It reads what you type, or asks for a password. */
	| { readonly state: "waiting" }
	/** Its program takes the whole screen, or waits for keys. */
	| { readonly state: "handoff"; readonly handoff: Handoff }
	| {
			readonly state: "ended";
			/** Such as "exit 1 · 4.2 s". */
			readonly text: string;
			/** Whether it failed, rather than you stopping it. */
			readonly failed: boolean;
	  };

/**
 * How a command with this status stands. `terminal` is the one it runs in,
 * while the view holds it, and `took` how long it ran, once that's known.
 */
export const runLook = (
	status: TerminalStatus,
	took: number | null,
	terminal: TerminalEntity | undefined
): RunLook => {
	if (status.state === "exited") {
		const failed = status.stopped !== true && status.code !== 0;
		return { state: "ended", text: endedText(status, took), failed };
	}
	const handoff = handoffOf(true, terminal);
	if (handoff !== null) return { state: "handoff", handoff };
	return { state: terminal && waitsForYou(terminal) ? "waiting" : "running" };
};
