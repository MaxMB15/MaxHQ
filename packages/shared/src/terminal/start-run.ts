// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Starting a command for an agent that no composer typed, such as the git
// commands of a Changes view: in a shell of its own and kept from the
// agent, as one typed after `!!` is, so its card shows the command, what
// it prints and any question.

import type { AgentId, TerminalId } from "../bindings";
import { attempt } from "../composer/send";
import { whyNot } from "../data/failure";
import type { ActionResult, DataSource } from "../data/source";
import { t } from "../i18n";
import type { ViewState } from "../view/replica";
import { openedTerminal, runCommand, type TerminalSize } from "./requests";
import { supportsSessions } from "./session";

/** What starting a command came to: its terminal, or why it didn't start. */
export type Started =
	| { readonly terminal: TerminalId; readonly error?: undefined }
	| { readonly error: string; readonly terminal?: undefined };

/** Why a command didn't run. */
export const notRun = (result: ActionResult): string => {
	const reason = whyNot(result);
	return reason
		? t("Couldn't run the command. {{reason}}.", { reason })
		: t("Couldn't run the command.");
};

/** Runs `command` for the agent in a shell of its own, kept from the agent. */
export const startApart = async (
	source: Pick<DataSource, "openTerminal" | "sessionRun">,
	view: ViewState,
	agent: AgentId,
	command: string,
	size: TerminalSize
): Promise<Started> => {
	const workspace = view.tables.agent.get(agent)?.workspace;
	const device = workspace ? view.tables.workspace.get(workspace)?.device : undefined;
	const result = await attempt(() =>
		// A device from before sessions runs each command in a shell of its own.
		device && supportsSessions(view, device)
			? source.sessionRun(agent, command, { private: true, fresh: true, size })
			: runCommand(source, agent, command, { private: true, size })
	);
	const terminal = openedTerminal(result);
	return terminal === null ? { error: notRun(result) } : { terminal };
};
