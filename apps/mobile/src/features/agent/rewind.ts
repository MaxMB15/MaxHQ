// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// "Edit from here" on the phone, apart from what draws it: why the agent
// can't go back now, and taking it back with the message in its box. The
// rules and words are the shared rewind.ts's.

import { goBack, rewindBlocked, type WentBack } from "@maxhq/shared/agent-view/rewind";
import type { AgentId, RewindPick, RewindPlan, TurnId } from "@maxhq/shared/bindings";
import type { DataSource } from "@maxhq/shared/data/source";
import { t } from "@maxhq/shared/i18n";
import { type QuoteInbox, quoteInbox } from "@maxhq/shared/pills/quote-inbox";
import type { ViewState } from "@maxhq/shared/view/replica";

import { boxSending } from "../composer/open-boxes";

/**
 * Why the agent can't go back right now, or null when it can as far as the
 * phone knows. A message on its way would end up after the cut, and its box
 * empties once it's sent, which would take the one that came back along.
 */
export const blockedNow = (view: ViewState, agent: AgentId): string | null =>
	boxSending(agent)
		? t("Your message to this agent is still on its way. Wait until it's sent.")
		: rewindBlocked(view, agent);

/**
 * Takes the agent back to just before the message that started `turn`, with
 * the files `pick` names, and gives why it couldn't or what became of the
 * files. The message goes in the box first, where the phone saves it: going
 * back can take a minute, and the system may close the app meanwhile. A
 * refusal takes it out again.
 */
export const takeBack = async (
	source: DataSource,
	view: ViewState,
	agent: AgentId,
	turn: TurnId,
	plan: RewindPlan,
	pick?: RewindPick,
	inbox: Pick<QuoteInbox, "sendRewound"> = quoteInbox
): Promise<WentBack> => {
	inbox.sendRewound(agent, plan, false);
	const went = await goBack(source, view, agent, turn, pick);
	if (went.refused !== undefined) inbox.sendRewound(agent, null, false);
	return went;
};
