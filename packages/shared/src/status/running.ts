// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What an agent whose turn ended still has going: what it waits on, such
// as the agents it started, a background task it marked or its next
// wakeup, and the jobs it left running for you, such as a dev server. A
// `maxd` from before Waiting says what it waits on with the jobs instead,
// and an older one sends none of it.

import { t } from "../i18n";

import type { Agent, AgentRunning, AgentWait, Timestamp } from "../bindings";

import type { Fact } from "./card";
import { formatDuration, formatWhen, listInWords } from "./format";

/** What the jobs say the agent waits on, leaving out a wakeup that's past. */
export const agentWait = (
	running: AgentRunning | null | undefined,
	now: Timestamp
): AgentWait | null => {
	const wait = running?.waiting ?? null;
	if (wait?.kind === "wakeup" && wait.at <= now) return null;
	return wait;
};

/**
 * What the agent waits on, which wakes it by itself, or null when it
 * doesn't wait: from its Waiting state, or for an idle agent on an older
 * `maxd`, from what it left running.
 */
export const waitOf = (
	agent: Pick<Agent, "activity" | "running">,
	now: Timestamp
): AgentWait | null => {
	const { activity } = agent;
	if (activity.state === "waiting") return activity.on;
	if (activity.state === "idle" || activity.state === "idle_cache_warm")
		return agentWait(agent.running, now);
	return null;
};

/**
 * What a done agent left running for you, such as a dev server, or null
 * when it waits on something or nothing runs.
 */
export const servingOf = (
	agent: Pick<Agent, "activity" | "running">,
	now: Timestamp
): AgentRunning | null => {
	const { activity, running } = agent;
	const done =
		activity.state === "done_unread" ||
		activity.state === "idle" ||
		activity.state === "idle_cache_warm";
	if (!done || !running || running.count === 0 || waitOf(agent, now)) return null;
	return running;
};

/** How many jobs still run, 0 when maxd doesn't say. */
export const jobCount = (running: AgentRunning | null | undefined): number => running?.count ?? 0;

/** The names of the jobs that still run, such as "pnpm dev, cargo watch and 2 more". */
export const jobNames = (running: AgentRunning): string => {
	const names = [...running.names];
	const more = running.count - names.length;
	if (more > 0) names.push(t("{{more}} more", { more }));
	return listInWords(names);
};

/** The "Still running" fact, when jobs still run. */
export const jobsFact = (running: AgentRunning | null | undefined): Fact[] =>
	running && running.count > 0 ? [{ label: t("Still running"), value: jobNames(running) }] : [];

/** The sentence for the jobs that still run, such as "2 processes still running: pnpm dev and cargo watch.". */
export const jobsSentence = (running: AgentRunning): string =>
	t("Processes still running", { count: running.count, names: jobNames(running) });

/** The lowest port the jobs listen on, if any. */
export const lowestPort = (running: AgentRunning): number | null =>
	running.ports && running.ports.length > 0 ? Math.min(...running.ports) : null;

/**
 * What a row says of what the agent waits on, such as "Waiting on 2
 * agents", "Waiting · wakes at 14:20" or "Waiting on pnpm test".
 */
export const waitText = (wait: AgentWait, now: Timestamp): string => {
	switch (wait.kind) {
		case "agents":
			return t("Waiting on {{count}} agents", { count: wait.count });
		case "task":
			return t("Waiting on {{name}}", { name: wait.name });
		case "wakeup":
			return t("Waiting · wakes at {{time}}", { time: formatWhen(wait.at, now) });
	}
};

/**
 * What a row says of a done agent that left jobs running for you, such as
 * "Done · serving :5173", or "Done · serving pnpm dev" with no port.
 */
export const servingText = (running: AgentRunning): string => {
	const port = lowestPort(running);
	if (port !== null) return t("Done · serving :{{port}}", { port: String(port) });
	return running.names.length > 0
		? t("Done · serving {{names}}", { names: jobNames(running) })
		: t("Done · serving");
};

/** The title and body for what an agent waits on. */
export const waitWords = (wait: AgentWait, now: Timestamp): { title: string; body: string } => {
	const title = waitText(wait, now);
	switch (wait.kind) {
		case "agents":
			return {
				title,
				body: t("Its turn ended, and it goes on by itself when they reply."),
			};
		case "task":
			return {
				title,
				body: t("It watches {{name}} and goes on when the task ends.", { name: wait.name }),
			};
		case "wakeup":
			return {
				title,
				body: t("It wakes itself at {{when}}, in {{left}}.", {
					when: formatWhen(wait.at, now),
					left: formatDuration(Math.max(0, wait.at - now)),
				}),
			};
	}
};
