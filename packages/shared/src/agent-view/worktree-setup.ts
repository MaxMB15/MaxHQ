// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What an agent's view says about the setup command of its worktree. While
// it runs, the agent and its messages wait for it, and Start now lets the
// agent go ahead. After one that failed, the agent started all the same.
// Its output is in the agent's timeline, as the card of a command you ran
// with `!`: the one with the project's setup command, or, while it runs
// and the setting changed since, the first still running.

import type { Agent, ItemId, TimelineItem } from "../bindings";
import { t } from "../i18n";

/** The setup command as the agent's view shows it. */
export type SetupLook = {
	readonly state: "running" | "failed";
	/** The command, when the app can tell it. */
	readonly command: string | null;
	/** Its card in the timeline, when that's loaded. */
	readonly card: ItemId | null;
};

type Run = Extract<TimelineItem, { kind: "user_run" }>;

/**
 * The setup command to show for `agent`, or null when there's nothing to
 * say. `kept` is the project's setup command as its device has it now. An
 * agent you stopped shows its Resume banner instead.
 */
export const setupOf = (
	agent: Pick<Agent, "worktree" | "activity">,
	kept: string | null,
	items: Iterable<TimelineItem>
): SetupLook | null => {
	const setup = agent.worktree?.setup;
	if ((setup !== "running" && setup !== "failed") || agent.activity.state === "paused")
		return null;
	const newest = [...items]
		.filter((item): item is Run => item.kind === "user_run")
		.sort((a, b) => b.ordinal - a.ordinal);
	const run =
		newest.find((one) => one.command === kept) ??
		(setup === "running"
			? newest.filter((one) => one.process.state === "running").at(-1)
			: undefined);
	return { state: setup, command: run?.command ?? kept, card: run?.id ?? null };
};

/** What the line above the composer says. */
export const setupText = ({ state, command }: SetupLook): string => {
	// The notice `maxd` leaves in the timeline says the agent started anyway.
	if (state === "failed")
		return command === null
			? t("The worktree's setup command failed.")
			: t("The worktree's setup command failed: {{command}}", { command });
	return command === null
		? t("Setting up the worktree. The agent starts after.")
		: t("Setting up the worktree with {{command}}. The agent starts after.", { command });
};

/** What a message that waits for the worktree says. */
export const worktreeWaitText = (agent: Pick<Agent, "worktree">): string =>
	agent.worktree?.setup === "running"
		? t("Waits for the worktree's setup command")
		: t("Waits for the agent's worktree");
