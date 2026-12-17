// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The standing yes: the devices you let an agent move itself to without
// asking. You give one on the card of a move it asks for, and take it back
// where the agent's other access shows. The device that runs the MaxHQ app
// keeps it, and it stays with the agent as that device moves it.

import { attempt } from "../composer/send";
import { t } from "../i18n";
import { deviceName } from "../view/select";

import { controlReason } from "./control";

import type { AgentId, DeviceId, MoveRight } from "../bindings";
import type { DataSource } from "../data/source";
import type { ViewState } from "../view/replica";

/** A device an agent may move to without asking. */
export type MoveAllowed = {
	/** The device that keeps it, where Take back goes. */
	readonly home: DeviceId;
	readonly right: MoveRight;
	/** The device's name. */
	readonly device: string;
};

/** Every standing yes the view holds, oldest first on each device. */
export const allMovesAllowed = (view: ViewState): readonly MoveAllowed[] =>
	[...view.tables.agent_controls.values()].flatMap((controls) =>
		(controls.moves ?? []).map((right) => ({
			home: controls.device,
			right,
			device: deviceName(view, right.to),
		}))
	);

/** Where `agent` may move without asking. */
export const movesAllowed = (view: ViewState, agent: AgentId): readonly MoveAllowed[] =>
	allMovesAllowed(view).filter(({ right }) => right.agent.agent === agent);

/** What it covers, for the line under each. */
export const moveAllowedHint = (): string =>
	t(
		"Only while the check there finds nothing wrong and no work stays behind. Never in a higher mode or across a container's wall."
	);

/**
 * Where one counts, for its row. One given while the agent ran on the device
 * that runs MaxHQ counts only there, and one given elsewhere only from there,
 * to what the card showed.
 */
export const moveAllowedWhere = ({ home, right }: MoveAllowed): string => {
	const on = right.bounds?.on ?? home;
	if (right.agent.device !== on) return t("Counts again once it's back where you allowed it");
	return right.bounds
		? t("From where it runs now, to the folder and account you saw")
		: t("It may move itself there");
};

/**
 * Takes one back, and says why it didn't go in a sentence for an error
 * line, or gives null once it did.
 */
export const takeBackMove = async (
	source: Pick<DataSource, "takeBackMove">,
	{ home, right }: MoveAllowed
): Promise<string | null> => {
	const reason = controlReason(
		await attempt(() => source.takeBackMove(home, right.agent, right.to))
	);
	return reason === null ? null : t("Couldn't take it back. {{reason}}", { reason });
};
