// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Read-only questions over the view's workflow runs: which runs a lead
// leads, which runs no agent leads yet, and what the chip on a lead says.
// A run that hasn't finished runs unless its device says it stopped with
// its agents or went quiet; a `maxd` too old to say shows it as running.

import { t } from "../i18n";

import type { AgentId, NodeStatus, ProjectId, RunKey, Timestamp, WorkflowRun } from "../bindings";
import { formatWhen } from "../status/format";
import { all, type ViewState } from "../view/replica";

/** One string per run, for maps and channel names. */
export const runName = (key: RunKey): string =>
	`${key.device}/${key.project}/${key.workflow}/${key.run}`;

/** Whether two keys name the same run. */
export const sameRun = (a: RunKey | null, b: RunKey | null): boolean =>
	a !== null && b !== null && runName(a) === runName(b);

const latestFirst = (a: WorkflowRun, b: WorkflowRun): number =>
	(b.last_activity ?? 0) - (a.last_activity ?? 0);

/** Whether a run still runs: it hasn't finished, and its device doesn't say it stopped or went quiet. */
export const runsNow = (run: WorkflowRun): boolean => !run.done && !run.stall;

/** Running runs first, then those that stopped or went quiet, then finished ones. */
const liveness = (run: WorkflowRun): number => (run.done ? 2 : run.stall ? 1 : 0);

/** The runs an agent leads, latest first, which is the run picker's order. */
export const runsOf = (view: ViewState, lead: AgentId): WorkflowRun[] =>
	all(view, "workflow_run")
		.filter((run) => run.orchestrators.includes(lead))
		.sort(latestFirst);

/** A project's runs that no agent leads yet, latest first. */
export const unboundRuns = (view: ViewState, project: ProjectId): WorkflowRun[] =>
	all(view, "workflow_run")
		.filter((run) => run.key.project === project && run.orchestrators.length === 0)
		.sort(latestFirst);

/**
 * Every run in a project, bound to a lead or not: running ones first, then
 * those that stopped or went quiet, then finished ones, each latest first.
 * This is the Workflows entry's order.
 */
export const projectRuns = (view: ViewState, project: ProjectId): WorkflowRun[] =>
	all(view, "workflow_run")
		.filter((run) => run.key.project === project)
		.sort((a, b) => liveness(a) - liveness(b) || latestFirst(a, b));

/**
 * The agents bound to the nodes of running runs, other than their leads.
 * The agent list leaves them out, since the Workflows entry shows their
 * run. Once a run stops or goes quiet, they show in the list again.
 */
export const liveRunAgents = (view: ViewState): ReadonlySet<AgentId> => {
	const agents = new Set<AgentId>();
	for (const run of all(view, "workflow_run")) {
		if (runsNow(run)) for (const agent of run.agents ?? []) agents.add(agent);
	}
	return agents;
};

/**
 * A run's state as a node status, for its glyph: waiting on you, busy,
 * out of date once it stopped or went quiet, failed or done.
 */
export const runStatus = (run: WorkflowRun): NodeStatus => {
	if (!run.done) return run.needs_you ? "waiting_human" : run.stall ? "stale" : "busy";
	return run.failed ? "failed" : "done";
};

/**
 * What a run that stopped or went quiet says in place of its progress:
 * "Stopped" once the agents that drove it stopped, or when it last
 * changed. Null for a run that runs or finished.
 */
export const runStallText = (run: WorkflowRun, now: Timestamp): string | null => {
	if (run.done || !run.stall) return null;
	if (run.stall === "stopped" || run.last_activity === null) return t("Stopped");
	return t("No updates since {{when}}", { when: formatWhen(run.last_activity, now) });
};

/** The run a key names, if the view has it. */
export const runAt = (view: ViewState, key: RunKey): WorkflowRun | undefined => {
	const name = runName(key);
	return all(view, "workflow_run").find((run) => runName(run.key) === name);
};

/** The agent that leads a run, once one does. */
export const leadOf = (view: ViewState, key: RunKey): AgentId | null =>
	runAt(view, key)?.orchestrators[0] ?? null;

/** What the chip on a lead's row and header says, for its latest run. */
export type RunChip = {
	readonly run: RunKey;
	/** The run's name, for its tooltip. */
	readonly label: string;
	/** The workflow and its progress, such as "pipeline 11/18". */
	readonly text: string;
	/** Its progress alone, such as "11/18", for where the workflow's name doesn't fit. */
	readonly steps: string;
	/** What it says to a screen reader, such as "Search filters, 11 of 18 done". */
	readonly spoken: string;
	readonly needsYou: boolean;
	readonly done: boolean;
	/** Set once it stopped with its agents or went quiet, before it finished. */
	readonly stalled: boolean;
};

/** A run's chip. */
export const runChip = (run: WorkflowRun): RunChip => {
	const { done, total } = run.progress;
	const steps = `${done}/${total}`;
	return {
		run: run.key,
		label: run.label,
		text: `${run.key.workflow} ${steps}`,
		steps,
		spoken: t("{{value1}}, {{value2}} of {{value3}} done{{value4}}", {
			value1: run.label,
			value2: done,
			value3: total,
			value4: run.needs_you
				? t(", needs you")
				: run.done || !run.stall
					? ""
					: run.stall === "stopped"
						? t(", stopped")
						: t(", no recent updates"),
		}),
		needsYou: run.needs_you,
		done: run.done,
		stalled: !run.done && !!run.stall,
	};
};

/** The chip for a lead's latest run, or null when it leads none. */
export const chipOf = (view: ViewState, lead: AgentId): RunChip | null => {
	const [latest] = runsOf(view, lead);
	return latest ? runChip(latest) : null;
};
