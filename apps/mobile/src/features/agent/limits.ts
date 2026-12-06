// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What an agent's memory and CPU look like on the phone: the chip on its
// row, and its Memory and CPU page with the busiest processes and its own
// limits, Compact at among them. Stop, Let it run, Start now and Restart
// CLI now come from the shared `agent-limits/actions`, as on the desktop.

import { t } from "@maxhq/shared/i18n";

import { keepsAgentLimits } from "@maxhq/shared/agent-limits/settings";
import { formatCpu, formatGb, processKey, usageChip } from "@maxhq/shared/agent-limits/usage";
import { agentDevice } from "@maxhq/shared/agent-view/move-agent";
import type {
	Agent,
	AgentUsage,
	Inbox,
	InboxChange,
	MemoryLimit,
	UsageProcess,
} from "@maxhq/shared/bindings";
import type { ActionResult, DataSource } from "@maxhq/shared/data/source";
import { takesCompactAt } from "@maxhq/shared/settings/compact-at";
import { failureLines, inboxFailureOf } from "@maxhq/shared/view/inbox-actions";
import type { ViewState } from "@maxhq/shared/view/replica";

/**
 * Whether the agent's More sheet offers Memory and CPU: a lead MaxHQ
 * holds, on a device that takes the limits or where it takes a Compact at
 * point.
 */
export const showsLimits = (view: ViewState, agent: Agent): boolean => {
	if (agent.parent !== null || agent.control !== "held") return false;
	const device = agentDevice(view, agent);
	return device !== null && (keepsAgentLimits(view, device) || takesCompactAt(view, agent));
};

/** The chip on an agent's row: its text, whether it stands out, and what a screen reader says. */
export type ChipLook = { readonly text: string; readonly hot: boolean; readonly spoken: string };

/** The chip by the shared rule, with an arrow while memory keeps growing. */
export const chipLook = (usage: AgentUsage | null | undefined): ChipLook | null => {
	const chip = usageChip(usage);
	if (!chip) return null;
	if (chip.kind === "cpu") return { text: chip.text, hot: true, spoken: chip.text };
	return chip.growing
		? {
				text: `${chip.text} ↗`,
				hot: true,
				spoken: t("{{memory}} and growing", { memory: chip.text }),
			}
		: { text: chip.text, hot: false, spoken: chip.text };
};

/** One of the busiest processes on the agent's page. */
export type BusyRow = {
	readonly key: string;
	readonly process: UsageProcess;
	/** Its CPU and memory, such as "340% CPU  1.2 GB". */
	readonly meta: string;
	/** Whether it runs after the agent's turn ended. */
	readonly after: boolean;
	/** Whether it has Stop: anything but the agent's CLI, which stops with the agent. */
	readonly stops: boolean;
};

/** The agent's busiest processes, as its device sorted them. */
export const busyRows = (usage: AgentUsage | null | undefined): BusyRow[] =>
	(usage?.top ?? []).map((process) => ({
		key: processKey(process),
		process,
		meta: [formatCpu(process.cpu), formatGb(process.memory)].join("  "),
		after: process.after_turn === true,
		stops: process.cli !== true,
	}));

/** The agent's own limits as its page shows them. */
export type OwnLimits = {
	readonly memory_limit: MemoryLimit;
	readonly keep_loaded: boolean;
	readonly full_speed: boolean;
	/** Where it compacts in tokens, 0 for its model's own, null for its device's default. */
	readonly compact_at: number | null;
};

/** What you picked on the page that the device hasn't shown back yet. */
export type LimitPicks = Partial<OwnLimits>;

/** The agent's limits from its inbox, with the defaults for what it leaves out. */
export const ownLimits = (inbox: Inbox): OwnLimits => ({
	memory_limit: inbox.memory_limit ?? { kind: "auto" },
	keep_loaded: inbox.keep_loaded ?? false,
	full_speed: inbox.full_speed ?? false,
	compact_at: inbox.compact_at ?? null,
});

const sameLimit = (a: MemoryLimit, b: MemoryLimit): boolean =>
	a.kind === b.kind && (a.kind !== "gib" || (b.kind === "gib" && a.gib === b.gib));

/** The limits the page shows: what you just picked over what the inbox says. */
export const shownLimits = (inbox: Inbox, picks: LimitPicks): OwnLimits => ({
	...ownLimits(inbox),
	...picks,
});

/** The picks the inbox doesn't show yet, so the page keeps them until it does. */
export const pendingPicks = (inbox: Inbox, picks: LimitPicks): LimitPicks => {
	const own = ownLimits(inbox);
	const left: { -readonly [K in keyof OwnLimits]?: OwnLimits[K] } = {};
	if (picks.memory_limit && !sameLimit(picks.memory_limit, own.memory_limit))
		left.memory_limit = picks.memory_limit;
	if (picks.keep_loaded !== undefined && picks.keep_loaded !== own.keep_loaded)
		left.keep_loaded = picks.keep_loaded;
	if (picks.full_speed !== undefined && picks.full_speed !== own.full_speed)
		left.full_speed = picks.full_speed;
	if (picks.compact_at !== undefined && picks.compact_at !== own.compact_at)
		left.compact_at = picks.compact_at;
	return left;
};

/** The pick a change stands for. */
export const pickOf = (change: InboxChange): LimitPicks => {
	switch (change.change) {
		case "memory_limit":
			return { memory_limit: change.limit };
		case "keep_loaded":
			return { keep_loaded: change.on };
		case "full_speed":
			return { full_speed: change.on };
		case "compact_at":
			return { compact_at: change.tokens };
		default:
			return {};
	}
};

/**
 * Sends one of the agent's limits. Resolves to the sentence that says why
 * it didn't go through, such as "Couldn't change Keep loaded for Fix the
 * flaky test. Devbox isn't connected.", or null.
 */
export const setLimit = async (
	source: Pick<DataSource, "setInbox">,
	agent: Agent,
	change: InboxChange
): Promise<string | null> => {
	let results: readonly ActionResult[];
	try {
		results = await source.setInbox([agent.id], change);
	} catch (error) {
		results = [
			{
				status: "error",
				error: {
					kind: "failed",
					message: error instanceof Error ? error.message : String(error),
				},
			},
		];
	}
	const reason = results.map(inboxFailureOf).find((why) => why !== null) ?? null;
	return reason === null ? null : failureLines(change, [{ agent, reason }]).join(" ");
};
