// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Queued switches on the sample agents, as `maxd` keeps them: a change
// waits on the agent while its turn runs, another one joins it, and Switch
// now makes it. No sample turn ever ends, so nothing else does.

import type { Account, AccountId, Agent, QueuedSwitch, SwitchAsk } from "../bindings";
import { turnRuns } from "../agent-view/switching";

/** The parts of an agent a switch changes. */
type Switched = Pick<Agent, "queued_switch" | "model" | "effort" | "account" | "vendor" | "route">;

const NOTHING: QueuedSwitch = { stage: { stage: "turn" } };

/** `agent` once `queued` is made. */
const made = (
	agent: Agent,
	queued: QueuedSwitch,
	account: (id: AccountId) => Account | undefined
): Switched => {
	const to = queued.account ? account(queued.account) : undefined;
	return {
		queued_switch: null,
		model: queued.model ?? agent.model,
		effort: queued.effort ?? agent.effort ?? null,
		account: to?.id ?? agent.account,
		vendor: to?.vendor ?? agent.vendor,
		route: agent.route ?? null,
	};
};

/** `agent` once you asked something of its priority list. */
const routed = (
	agent: Agent,
	ask: Extract<SwitchAsk, { ask: "stay" | "follow" }>,
	account: (id: AccountId) => Account | undefined
): Switched => {
	const { route } = agent;
	const kept: Switched = { ...agent, queued_switch: null };
	if (!route) return kept;
	if (ask.ask === "stay") return { ...kept, route: { ...route, stays: true, next: null } };
	const to = ask.now ? (route.next?.step ?? 0) : (route.step ?? 0);
	const step = route.steps[to];
	const next = { ...route, stays: false, step: to, next: null, held: null };
	if (!ask.now || !step) return { ...kept, route: { ...route, stays: false } };
	const queued: QueuedSwitch = {
		stage: { stage: "turn" },
		model: step.model ?? "",
		account: step.account === agent.account ? null : step.account,
	};
	return turnRuns(agent)
		? { ...kept, queued_switch: queued }
		: { ...made(agent, queued, account), route: next };
};

/** `agent` after `ask`, with `account` to look up what a pick names. */
export const mockSwitched = (
	agent: Agent,
	ask: SwitchAsk,
	account: (id: AccountId) => Account | undefined
): Switched => {
	const kept: Switched = {
		queued_switch: null,
		model: agent.model,
		effort: agent.effort ?? null,
		account: agent.account,
		vendor: agent.vendor,
		route: agent.route ?? null,
	};
	const queued = agent.queued_switch ?? NOTHING;
	if (ask.ask === "cancel") return kept;
	if (ask.ask === "now") return made(agent, queued, account);
	if (ask.ask !== "queue") return routed(agent, ask, account);
	const { change } = ask;
	const next: QueuedSwitch = { ...queued, stage: { stage: "turn" } };
	if (change.change === "restart") next.restart = change.on;
	else if (change.change === "effort") next.effort = change.effort;
	else {
		const to = change.account ?? agent.account;
		const models = (to === null ? undefined : account(to))?.models;
		next.model = change.model;
		next.model_label = models?.find((model) => model.id === change.model)?.label ?? null;
		next.account = change.account ?? null;
	}
	const moves = next.account != null;
	if (next.model == null && next.effort == null && next.restart !== true) return kept;
	next.stops_turn =
		agent.vendor !== "claude" || moves || next.effort != null || next.restart === true;
	return turnRuns(agent) ? { ...kept, queued_switch: next } : made(agent, next, account);
};
