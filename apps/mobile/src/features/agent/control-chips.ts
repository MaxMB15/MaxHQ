// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The chips under an agent's header for control given with a pill: the
// agents it controls, and the agents that control it. Each takes the
// control back, from either side.

import { t } from "@maxhq/shared/i18n";

import { controlsHeldBy, controlsOver } from "@maxhq/shared/agent-access/control";
import { agentDevice } from "@maxhq/shared/agent-view/move-agent";
import type { AgentId, ControlGrant, DeviceId } from "@maxhq/shared/bindings";
import { attempt, failureOf } from "@maxhq/shared/composer/send";
import type { DataSource } from "@maxhq/shared/data/source";
import type { ViewState } from "@maxhq/shared/view/replica";

/** One chip, with what Take back sends. */
export type ControlChip = {
	readonly key: string;
	/** Such as "Controls Reviewer" or "Controlled by Planner". */
	readonly label: string;
	/** When it ends on its own, or null when it lasts until taken back. */
	readonly ends: string | null;
	/** What Take back asks. */
	readonly question: { readonly title: string; readonly detail: string };
	readonly holder: AgentId;
	/** The holder's device, or null while the view lacks its folder, which Take back needs. */
	readonly holderDevice: DeviceId | null;
	readonly target: AgentId;
	readonly targetDevice: DeviceId;
};

const titleOf = (view: ViewState, agent: AgentId): string =>
	view.tables.agent.get(agent)?.title || t("This agent");

/** Where `agent` runs, or null while the view lacks it or its folder. */
export const deviceOfAgent = (view: ViewState, agent: AgentId): DeviceId | null => {
	const found = view.tables.agent.get(agent);
	return found ? agentDevice(view, found) : null;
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
	question: takeBackQuestion(titleOf(view, grant.holder), titleOf(view, grant.target)),
	holder: grant.holder,
	holderDevice: deviceOfAgent(view, grant.holder),
	target: grant.target,
	targetDevice: grant.target_device,
});

/** The chips for `agent`: what it controls first, then what controls it. */
export const controlChips = (view: ViewState, agent: AgentId): ControlChip[] => [
	...controlsHeldBy(view, agent).map((grant) =>
		chipOf(view, grant, t("Controls {{name}}", { name: titleOf(view, grant.target) }))
	),
	...controlsOver(view, agent).map((grant) =>
		chipOf(view, grant, t("Controlled by {{name}}", { name: titleOf(view, grant.holder) }))
	),
];

/** What Take back asks, and sends: who holds control of whom, and where each runs. */
export type TakeBackOf = Pick<
	ControlChip,
	"question" | "holder" | "holderDevice" | "target" | "targetDevice"
>;

/** Takes control back. Returns why it didn't go, or null once it did. */
export const takeBack = async (source: DataSource, chip: TakeBackOf): Promise<string | null> => {
	const device = chip.holderDevice;
	const reason =
		device === null
			? t("MaxHQ doesn't know where the agent runs yet.")
			: failureOf(
					await attempt(() =>
						source.takeBackControl(chip.holder, device, chip.target, chip.targetDevice)
					)
				);
	if (reason === null) return null;
	return t("Couldn't take control back. {{reason}}", {
		reason: /[.!?]$/.test(reason) ? reason : `${reason}.`,
	});
};
