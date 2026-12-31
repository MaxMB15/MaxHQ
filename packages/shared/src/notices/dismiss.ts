// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Dismissing what an agent waits on you with: it leaves the bell, Needs you,
// the badges and the notifications on every device, and the agent still
// waits. Its card stays in its own pane, its row still says Input, quietly,
// and Earlier in the bell says it still waits. The agent's device keeps how
// far you dismissed, so the same prompt never comes back by itself and the
// next one shows. Answering nothing is what sets it apart from Dismiss on a
// question's own card, which tells the agent to go on without an answer.

import {
	type Agent,
	type DeviceId,
	INBOX_CLEAR_SINCE,
	PUT_BACK_SINCE,
	type Timestamp,
} from "../bindings";
import { t } from "../i18n";
import { dismissibleOf } from "../view/badge";
import type { InboxStep } from "../view/inbox-actions";
import type { ViewState } from "../view/replica";
import { linkForDevice } from "../view/select";

/**
 * Whether the device's maxd keeps what you dismiss. A link that's down keeps
 * the version it last had, so a change waits in the outbox.
 */
export const takesClear = (view: ViewState, device: DeviceId): boolean =>
	(linkForDevice(view, device)?.protocol ?? 0) >= INBOX_CLEAR_SINCE;

/** Whether the device's maxd can put back what you dismissed. */
export const takesPutBack = (view: ViewState, device: DeviceId): boolean =>
	(linkForDevice(view, device)?.protocol ?? 0) >= PUT_BACK_SINCE;

const deviceOf = (view: ViewState, agent: Agent): DeviceId =>
	view.tables.workspace.get(agent.workspace)?.device ?? "";

/** The agent whose inbox it is: the agent's lead, for a sub-agent. */
const leadOf = (view: ViewState, agent: Agent): Agent =>
	(agent.parent === null ? undefined : view.tables.agent.get(agent.parent)) ?? agent;

/**
 * The change that dismisses what `agent` wanted up to `through`, or null
 * where its device can't keep that.
 */
export const dismissStep = (
	view: ViewState,
	agent: Agent,
	through: Timestamp
): InboxStep | null => {
	const lead = leadOf(view, agent);
	return takesClear(view, deviceOf(view, lead))
		? { agents: [lead.id], change: { change: "clear", through } }
		: null;
};

/** What a menu's Dismiss and its way back do, each empty when it has nothing to act on. */
export type DismissSteps = {
	readonly dismiss: readonly InboxStep[];
	readonly putBack: readonly InboxStep[];
};

/** What the menu for these lead agents offers about what they wait on you with. */
export const dismissSteps = (
	view: ViewState,
	targets: readonly Agent[],
	now: Timestamp
): DismissSteps => {
	const dismiss: InboxStep[] = [];
	const putBack: InboxStep[] = [];
	for (const agent of targets) {
		const found = dismissibleOf(view, agent, now);
		if (!found) continue;
		if (!found.cleared) {
			const step = dismissStep(view, agent, found.through);
			if (step) dismiss.push(step);
		} else if (takesPutBack(view, deviceOf(view, agent))) {
			putBack.push({ agents: [agent.id], change: { change: "put_back", cleared: null } });
		}
	}
	return { dismiss, putBack };
};

/** The words for dismissing and its way back, which read the same everywhere. */
export const DISMISS_WORDS = {
	/** The menu's, on an agent's row and a run's card. */
	get dismiss() {
		return t("Dismiss notification");
	},
	get putBack() {
		return t("Put notification back");
	},
	/** What a pointer resting on a Dismiss says. */
	get hint() {
		return t("Dismiss. It still waits on you");
	},
	/** What the mark of one you dismissed says. */
	get quiet() {
		return t("Dismissed. It still waits on you");
	},
};
