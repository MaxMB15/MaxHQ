// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What a Control pill gives, for the confirm before a message that carries
// one and for the chips that show it afterward. The confirm names the
// target's mode and device and whether the grant reaches another device;
// the views word those facts. The control grants themselves arrive as each
// device's `agent_controls`.

import { t } from "../i18n";
import { agentDevice } from "../agent-view/move-agent";
import { attempt } from "../composer/send";
import { whyNot } from "../data/failure";
import { deviceName } from "../view/select";

import type { AgentId, ControlGrant, DeviceId, PermissionMode } from "../bindings";
import type { ActionResult, DataSource } from "../data/source";
import type { ViewState } from "../view/replica";

/** What the confirm for a Control pill should name. */
export type ControlFacts = {
	/** The mode the target runs in, or null while it's unknown. */
	readonly mode: PermissionMode | null;
	/** The device the target runs on, or null while the view lacks its folder. */
	readonly device: DeviceId | null;
	/** That device's name, or null with it. */
	readonly deviceName: string | null;
	/** The device the holder runs on, or null while the view lacks its folder. */
	readonly holderDevice: DeviceId | null;
	/** Whether the two run on different devices, so the grant reaches another one. */
	readonly crossesDevices: boolean;
};

/** The mode an agent runs in: what its CLI reports, or what you asked for. */
const modeOf = (view: ViewState, agent: AgentId): PermissionMode | null => {
	const permission = view.tables.agent.get(agent)?.permission ?? null;
	return permission?.effective ?? permission?.requested ?? null;
};

/** What the confirm should name before `holder` gets control of `target`. */
export const controlFacts = (view: ViewState, holder: AgentId, target: AgentId): ControlFacts => {
	const where = (agent: AgentId): DeviceId | null => {
		const found = view.tables.agent.get(agent);
		return found ? agentDevice(view, found) : null;
	};
	const device = where(target);
	const holderDevice = where(holder);
	return {
		mode: modeOf(view, target),
		device,
		deviceName: device === null ? null : deviceName(view, device),
		holderDevice,
		crossesDevices: device !== null && holderDevice !== null && device !== holderDevice,
	};
};

/** The risk a Control pill carries, in a sentence, for its confirm. */
export const controlRisk = (holder: string, target: string): string =>
	t(
		"{{holder}} can then message, stop and move {{target}}, and {{target}} may run in a broader mode or on another device.",
		{ holder, target }
	);

/**
 * The control grants the view holds, from every device's list. A grant on
 * two devices shows once, as the holder's device keeps it.
 */
export const controlGrants = (view: ViewState): readonly ControlGrant[] => {
	const seen = new Set<string>();
	const grants: ControlGrant[] = [];
	for (const controls of view.tables.agent_controls.values()) {
		for (const grant of controls.grants) {
			const id = `${grant.holder}>${grant.target}`;
			if (seen.has(id)) continue;
			seen.add(id);
			grants.push(grant);
		}
	}
	return grants;
};

/** The grants that give `holder` control of other agents. */
export const controlsHeldBy = (view: ViewState, holder: AgentId): readonly ControlGrant[] =>
	controlGrants(view).filter((grant) => grant.holder === holder);

/** The grants that give other agents control of `target`. */
export const controlsOver = (view: ViewState, target: AgentId): readonly ControlGrant[] =>
	controlGrants(view).filter((grant) => grant.target === target);

/** maxd's refusals of a control grant, in the reader's language. */
const REFUSALS: Record<string, () => string> = {
	"Only you can let one agent control another, from MaxHQ itself.": () =>
		t("Only you can let one agent control another, from MaxHQ itself."),
	"An agent already controls itself.": () => t("An agent already controls itself."),
	"MaxHQ's dispatcher doesn't take control of agents this way.": () =>
		t("MaxHQ's dispatcher doesn't take control of agents this way."),
	"That permission belongs to another agent.": () =>
		t("That permission belongs to another agent."),
	"Send this to the holder's device first.": () => t("Send this to the holder's device first."),
	"Neither agent runs on this device.": () => t("Neither agent runs on this device."),
	"That agent is MaxHQ's dispatcher, which only the user talks to.": () =>
		t("That agent is MaxHQ's dispatcher, which only the user talks to."),
};

/** A refused control grant's reason, in the reader's language when it's one maxd words. */
export const shownControlRefusal = (reason: string): string => REFUSALS[reason]?.() ?? reason;

/** The two agents a pill's control joins, which is all Take back needs. */
export type ControlPair = Pick<ControlGrant, "holder" | "target" | "target_device">;

/**
 * The device that keeps `grant`, where Take back goes: the holder's, from
 * its folder, or else the device whose list holds it apart from the
 * target's copy. Null when neither is known.
 */
export const grantHome = (view: ViewState, grant: ControlPair): DeviceId | null => {
	const holder = view.tables.agent.get(grant.holder);
	const device = holder ? agentDevice(view, holder) : null;
	if (device !== null) return device;
	const lists = [...view.tables.agent_controls.values()].filter((list) =>
		list.grants.some((each) => each.holder === grant.holder && each.target === grant.target)
	);
	return (lists.find((list) => list.device !== grant.target_device) ?? lists[0])?.device ?? null;
};

/**
 * Takes back a pill's control at the device that keeps it. With none
 * known, it fails without asking any device.
 */
export const takeBackGrant = (
	source: Pick<DataSource, "takeBackControl">,
	view: ViewState,
	grant: ControlPair
): Promise<ActionResult> => {
	const home = grantHome(view, grant);
	return home === null
		? Promise.resolve({
				status: "error",
				error: {
					kind: "failed",
					message: t("MaxHQ doesn't know where the agent runs yet."),
				},
			})
		: source.takeBackControl(grant.holder, home, grant.target, grant.target_device);
};

/**
 * Why a control grant or its take back didn't go through, in words such as
 * "Mac isn't connected", or null when it did.
 */
export const controlFailure = (result: ActionResult): string | null =>
	result.status === "ok" && result.data.status === "refused"
		? shownControlRefusal(result.data.reason)
		: whyNot(result);

/** Why it didn't go through, as a sentence with its period, or null when it did. */
export const controlReason = (result: ActionResult): string | null => {
	const reason = controlFailure(result);
	return reason === null || /[.!?]$/.test(reason) ? reason : `${reason}.`;
};

/**
 * Takes back a pill's control, and says why it didn't go in a sentence for
 * an error line, or gives null once it did.
 */
export const takeBack = async (
	source: Pick<DataSource, "takeBackControl">,
	view: ViewState,
	grant: ControlPair
): Promise<string | null> => {
	const reason = controlReason(await attempt(() => takeBackGrant(source, view, grant)));
	return reason === null ? null : t("Couldn't take control back. {{reason}}", { reason });
};
