// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What the terminal button in the composer's footer says of an agent's
// drawer tabs: nothing while they wait at their prompts, the command one
// runs, or that one asks for a password. A password comes first, as it
// waits on you.

import { promptLine } from "../agent-view/prompt-jump";
import type { TerminalId } from "../bindings";

import { runningCommand, runsCommand, tabTitle } from "./drawer";
import type { TerminalEntity } from "./select";

/** The most of a command the button shows, its ellipsis included. */
export const BUTTON_COMMAND = 18;

/** What the terminal button shows. */
export type TerminalButtonState =
	| { readonly type: "idle" }
	/** `command` runs in the first tab that runs one, and `more` other tabs run one too. */
	| { readonly type: "running"; readonly command: string; readonly more: number }
	/** The tab that asks for a password, which a click opens on. */
	| { readonly type: "password"; readonly terminal: TerminalId };

/** What the button shows of these drawer tabs, in the order the drawer shows them. */
export const terminalButton = (tabs: readonly TerminalEntity[]): TerminalButtonState => {
	const asking = tabs.find((tab) => tab.status.state === "running" && tab.password_prompt);
	if (asking) return { type: "password", terminal: asking.id };
	const running = tabs.filter(runsCommand);
	const first = running[0];
	if (!first) return { type: "idle" };
	return {
		type: "running",
		command: runningCommand(first) ?? tabTitle(first),
		more: running.length - 1,
	};
};

/** The button's label for a running command: its first line cut short, then "+1" for one more. */
export const runningLabel = (command: string, more: number): string => {
	const line = promptLine(command, BUTTON_COMMAND);
	return more > 0 ? `${line} +${more}` : line;
};
