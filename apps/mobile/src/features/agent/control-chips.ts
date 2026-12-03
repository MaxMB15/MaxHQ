// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The chips under an agent's header for control given with a pill: the
// agents it controls, and the agents that control it. Each takes the
// control back, from either side, through the shared take back.

import { t } from "@maxhq/shared/i18n";

import { type ControlPair, controlsHeldBy, controlsOver } from "@maxhq/shared/agent-access/control";
import { agentName } from "@maxhq/shared/agent-access/grant";
import type { AgentId, ControlGrant } from "@maxhq/shared/bindings";
import type { ViewState } from "@maxhq/shared/view/replica";

/** What Take back asks, and the control it takes back. */
export type TakeBackOf = {
	readonly question: { readonly title: string; readonly detail: string };
	readonly grant: ControlPair;
};

/** One chip, with what Take back asks and sends. */
export type ControlChip = TakeBackOf & {
	readonly key: string;
	/** Such as "Controls Reviewer" or "Controlled by Planner". */
	readonly label: string;
	/** When it ends on its own, or null when it lasts until taken back. */
	readonly ends: string | null;
};

/** What Take back asks first, by the agents' names. */
export const takeBackQuestion = (
	holder: string,
	target: string
): { readonly title: string; readonly detail: string } => ({
	title: t("Take back control?"),
	detail: t("{{holder}} can no longer message, stop or move {{target}}.", { holder, target }),
});

const chipOf = (view: ViewState, grant: ControlGrant, label: string): ControlChip => ({
	key: `${grant.holder}>${grant.target}`,
	label,
	ends: grant.pill.until === "reply_ends" ? t("Until this reply ends") : null,
	question: takeBackQuestion(agentName(view, grant.holder), agentName(view, grant.target)),
	grant: { holder: grant.holder, target: grant.target, target_device: grant.target_device },
});

/** The chips for `agent`: what it controls first, then what controls it. */
export const controlChips = (view: ViewState, agent: AgentId): ControlChip[] => [
	...controlsHeldBy(view, agent).map((grant) =>
		chipOf(view, grant, t("Controls {{target}}", { target: agentName(view, grant.target) }))
	),
	...controlsOver(view, agent).map((grant) =>
		chipOf(
			view,
			grant,
			t("Controlled by {{holder}}", { holder: agentName(view, grant.holder) })
		)
	),
];
