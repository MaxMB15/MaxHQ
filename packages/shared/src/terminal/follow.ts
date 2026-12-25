// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// An agent following a command you ran with `!`. Once a message of yours
// took the command along, the agent may read what it prints and wait for
// its end, for as long as the command isn't private. So a card your message
// took still switches each command between shared and private.

import {
	type AgentId,
	type DeviceId,
	type ItemId,
	READ_RUNS_SINCE,
	type SessionBlock,
} from "../bindings";
import { attempt } from "../composer/send";
import { whyNot } from "../data/failure";
import type { DataSource } from "../data/source";
import { t } from "../i18n";
import type { ViewState } from "../view/replica";
import { linkForDevice } from "../view/select";

import type { UserRunItem } from "./output";
import type { UserSessionItem } from "./session";

/** Whether the device's `maxd` lets an agent follow a command you sent it. */
export const supportsFollowing = (view: ViewState, device: DeviceId): boolean =>
	(linkForDevice(view, device)?.protocol ?? 0) >= READ_RUNS_SINCE;

/**
 * Whether you can switch a card's commands between shared and private: until
 * a message closes it, and after one that took it along when the agent can
 * follow them.
 */
export const cardSwitches = (
	item: Pick<UserSessionItem, "sealed" | "sent">,
	follows: boolean
): boolean => !item.sealed || (item.sent && follows);

/** The same for a command that ran on its own, once a message took its output along. */
export const runSwitches = (item: Pick<UserRunItem, "sent">, follows: boolean): boolean =>
	item.sent === true && follows;

/** What a card says while the agent waits for its command to end. */
export const awaitedLabel = (): string => t("The agent is waiting on this");

/**
 * Keeps a command from the agent, or shares it again, and answers why it
 * didn't go, or null when it did. A command that ran on its own has block 0.
 */
export const shareCommand = async (
	source: Pick<DataSource, "sessionShare">,
	agent: AgentId,
	item: ItemId,
	command: Pick<SessionBlock, "id" | "private">
): Promise<string | null> => {
	const reason = whyNot(
		await attempt(() => source.sessionShare(agent, item, command.id, !command.private))
	);
	if (reason === null) return null;
	return reason
		? t("Couldn't change who sees the command. {{reason}}.", { reason })
		: t("Couldn't change who sees the command.");
};
