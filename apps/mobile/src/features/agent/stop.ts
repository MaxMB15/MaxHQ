// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Stop on one of an agent's processes, the same from its Memory and CPU
// page, its runaway card and its device's Load page, with the question the
// desktop asks: it names the process and what stops with it. The device's
// `maxd` then ends it or says why not.

import { type StoppableProcess, stopQuestion } from "@maxhq/shared/agent-limits/actions";
import type { Agent } from "@maxhq/shared/bindings";

import { confirm } from "../../ui/choose";

/** Asks before stopping `process` of `agent`, and runs `stop` on yes. */
export const askToStop = (
	agent: Pick<Agent, "title">,
	process: StoppableProcess,
	stop: () => void
): void => {
	const question = stopQuestion(agent.title, process);
	confirm({ ...question, icon: "stop" }, question.action, stop);
};
