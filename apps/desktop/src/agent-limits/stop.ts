// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Stop on one of an agent's processes, the same from the agent menu, the
// runaway card and the Load page: the window's confirmation names the
// process and what stops with it, then its `maxd` ends it or says why not.
// The agent's own CLI never gets that far.

import {
	canStopProcess,
	itsCliText,
	type StoppableProcess,
	stopProcessFor,
	stopQuestion,
} from "@maxhq/shared/agent-limits/actions";
import type { Agent } from "@maxhq/shared/bindings";

import type { Services } from "@/app/services";
import { requestConfirm } from "@/components/confirm";

/**
 * Asks, then stops `process` of `agent`. Resolves with why it didn't stop,
 * or null when it did or you said no.
 */
export const confirmAndStop = async (
	services: Services,
	agent: Pick<Agent, "id" | "title">,
	process: StoppableProcess
): Promise<string | null> => {
	if (!canStopProcess(process)) return itsCliText();
	if (!(await requestConfirm(services, stopQuestion(agent.title, process)))) return null;
	return stopProcessFor(services.source, agent.id, process);
};
