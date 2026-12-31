// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A switch that waits for an agent's turn to end: another model, one of
// another account's, another effort level, or a restart of its CLI. A pick
// made while a turn runs queues one, and `maxd` keeps it on the agent. The
// pill above the composer, the model and effort pickers and the menu with
// Restart CLI draw from here on every client. A `maxd` from before
// `QUEUED_SWITCH_SINCE` keeps none, so a pick goes to it at once, as before.

import {
	type AccountId,
	type Agent,
	type AgentId,
	QUEUED_SWITCH_SINCE,
	type QueuedSwitch,
	type SwitchAsk,
	type SwitchChange,
	type SwitchStage,
} from "../bindings";
import { turnOf } from "../composer/send";
import type { ActionResult, DataSource } from "../data/source";
import { t } from "../i18n";
import { errorReason } from "../status/activity";
import { accountName } from "../status/usage";
import type { ViewState } from "../view/replica";
import { linkForDevice, modelsOf } from "../view/select";

import { currentModel, modelLabel } from "./controls";
import { effortLabel, effortLevel } from "./effort";
import { agentDevice } from "./move-agent";

/** Whether the agent's `maxd` keeps a switch for it: a lead MaxHQ holds. */
export const keepsSwitch = (view: ViewState, agent: Agent): boolean => {
	if (agent.control !== "held" || agent.parent !== null) return false;
	const device = agentDevice(view, agent);
	const protocol = device === null ? null : linkForDevice(view, device)?.protocol;
	return protocol != null && protocol >= QUEUED_SWITCH_SINCE;
};

/** Whether a turn of the agent's runs, or waits on you, so a change has to wait for its end. */
export const turnRuns = (agent: Pick<Agent, "activity">): boolean => {
	const turn = turnOf(agent.activity);
	return turn === "busy" || turn === "prompt";
};

/** Whether what you pick for the agent now is queued rather than set. */
const queues = (view: ViewState, agent: Agent): boolean =>
	keepsSwitch(view, agent) && (agent.queued_switch != null || turnRuns(agent));

const queue = (
	source: Pick<DataSource, "switchAgent">,
	agent: AgentId,
	change: SwitchChange
): Promise<ActionResult> => source.switchAgent(agent, { ask: "queue", change });

/** The models the agent's own account runs. */
const ownModels = (view: ViewState, agent: Agent) =>
	modelsOf(view, agent.account ? view.tables.account.get(agent.account) : undefined);

/**
 * Runs the agent on `model`, one of `account`'s when that's another one:
 * from the end of the turn that runs, or at once when none does. The model
 * it runs now takes back the one queued.
 */
export const pickModel = (
	source: Pick<DataSource, "switchAgent" | "setModel">,
	view: ViewState,
	agent: Agent,
	model: string,
	account?: AccountId
): Promise<ActionResult> => {
	if (!queues(view, agent)) return source.setModel(agent.id, model, account);
	const same =
		account === undefined && model === currentModel(agent.model, ownModels(view, agent));
	return queue(source, agent.id, {
		change: "model",
		model: same ? null : model,
		...(account === undefined ? {} : { account }),
	});
};

/** Runs the agent at `effort`, as `pickModel` does for a model. */
export const pickEffort = (
	source: Pick<DataSource, "switchAgent" | "setEffort">,
	view: ViewState,
	agent: Agent,
	effort: string
): Promise<ActionResult> => {
	if (!queues(view, agent)) return source.setEffort(agent.id, effort);
	const runs = effortLevel(agent.effort ?? null, agent.model, ownModels(view, agent));
	return queue(source, agent.id, { change: "effort", effort: effort === runs ? null : effort });
};

/** What the model picker marks as picked for later. */
export type QueuedModel = {
	readonly model: string;
	/** The account it's of, or null for the agent's own. */
	readonly account: AccountId | null;
	/** What stands beside it, such as "After this turn". */
	readonly tag: string;
};

const tagOf = (stage: SwitchStage): string =>
	stage.stage === "turn"
		? t("After this turn")
		: stage.stage === "failed"
			? t("Failed")
			: t("Waiting");

/** The model queued for the agent, or null when none is. */
export const queuedModel = (agent: Agent): QueuedModel | null => {
	const queued = agent.queued_switch;
	return queued?.model == null
		? null
		: { model: queued.model, account: queued.account ?? null, tag: tagOf(queued.stage) };
};

/** Something you can do about a queued switch. */
export type SwitchAction = {
	readonly id: "go_on" | "now" | "cancel" | "stay" | "follow" | "go";
	readonly label: string;
	readonly detail: string;
	readonly ask: SwitchAsk;
};

/** A queued switch as its pill shows it. */
export type SwitchLook = {
	/** Such as "Opus 5.6 after this turn". */
	readonly text: string;
	/** Why it failed, or null while it waits. */
	readonly failure: string | null;
	/** What its menu offers. */
	readonly actions: readonly SwitchAction[];
};

/** What the agent switches to, such as "Opus 5.6 · High effort". */
const what = (view: ViewState, agent: Agent, queued: QueuedSwitch): string => {
	const parts: string[] = [];
	if (queued.model != null) {
		const account = queued.account ? view.tables.account.get(queued.account) : undefined;
		const models = account ? modelsOf(view, account) : ownModels(view, agent);
		const model = queued.model_label ?? modelLabel(queued.model || null, models);
		parts.push(
			account
				? t("{{model}} on {{account}}", {
						model,
						account: accountName(account, view.tables.model_server),
					})
				: model
		);
	}
	if (queued.effort != null)
		parts.push(t("{{effort}} effort", { effort: effortLabel(queued.effort) }));
	if (queued.restart) parts.push(t("CLI restart"));
	return parts.join(" · ");
};

const textOf = (what: string, stage: SwitchStage): string => {
	switch (stage.stage) {
		case "turn":
			return t("{{what}} after this turn", { what });
		case "work":
			return t("{{what}} once its background work ends", { what });
		case "others":
			return t("{{what}} once your other Codex agents finish", { what });
		case "applying":
			return t("Switching to {{what}}…", { what });
		case "failed":
			return t("Couldn't switch to {{what}}", { what });
	}
};

/** Whether the switch is only a restart, which its words then say. */
const onlyRestarts = (queued: QueuedSwitch): boolean =>
	queued.model == null && queued.effort == null;

// Making it now, once or with the agent going on after it. Nothing makes
// one that waits for other agents sooner, since their turns would stop.
const nowActions = (agent: Agent, queued: QueuedSwitch, name: string): SwitchAction[] => {
	const { stage } = queued;
	const now = (label: string, detail: string): SwitchAction => ({
		id: "now",
		label,
		detail,
		ask: { ask: "now", go_on: false },
	});
	if (stage.stage === "failed")
		return [now(t("Try again"), t("Messages you queued are sent once it works."))];
	if (stage.stage === "applying" || stage.stage === "others") return [];
	const label = onlyRestarts(queued) ? t("Restart now") : t("Switch now");
	if (queued.stops_turn !== true)
		return [
			now(label, t("This turn goes on, with {{what}} from its next step.", { what: name })),
		];
	const left = stage.stage === "work";
	const plain = now(
		label,
		left
			? t("Ends what the agent left running.")
			: t("Stops this turn. Messages you queued are sent next.")
	);
	// With nothing it was in the middle of, there's nothing to go on with.
	if (!turnRuns(agent)) return [plain];
	return [
		{
			id: "go_on",
			label: onlyRestarts(queued)
				? t("Restart now, then continue")
				: t("Switch now, then continue"),
			detail: left
				? t("Ends what the agent left running, and asks it to go on after.")
				: t("Stops this turn, and asks the agent to go on with it after."),
			ask: { ask: "now", go_on: true },
		},
		plain,
	];
};

/** The agent's queued switch as its pill shows it, or null when it has none. */
export const switchLook = (view: ViewState, agent: Agent): SwitchLook | null => {
	const queued = agent.queued_switch;
	if (queued == null) return null;
	const name = what(view, agent, queued);
	const { stage } = queued;
	return {
		text: textOf(name, stage),
		failure: stage.stage === "failed" ? errorReason(stage.reason) : null,
		actions: [...nowActions(agent, queued, name), CANCEL_SWITCH],
	};
};

/** Takes a queued switch back. */
export const CANCEL_SWITCH: SwitchAction = {
	id: "cancel",
	get label() {
		return t("Don't switch");
	},
	get detail() {
		return t("The agent stays as it is, and gets the messages you queued.");
	},
	ask: { ask: "cancel" },
};

/** The ID prefix `maxd` gives a message it keeps back until a switch is made. */
const BEHIND_SWITCH = "maxhq-switch-";

/** Whether a queued message waits for a switch rather than for the turn's end alone. */
export const waitsForSwitch = (message: { readonly id: string }): boolean =>
	message.id.startsWith(BEHIND_SWITCH);

/** What a message says that waits for the agent's switch. */
export const behindSwitchText = (agent: Pick<Agent, "queued_switch">): string =>
	agent.queued_switch?.stage.stage === "failed"
		? t("Waits until you try the switch again or cancel it")
		: t("Queued, sends after the switch");
