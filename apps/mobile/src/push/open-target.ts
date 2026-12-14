// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Where a tap on a push goes, apart from the navigation so it can be
// tested: a run that waits for your review opens the inbox at its card, a
// notice about an account opens Usage, and anything else opens its agent,
// at the prompt it's about when it's about one.

import type { AgentId, AttentionId, RunGateId } from "@maxhq/shared/bindings";
import { aboutAccount, type PushTarget, runGateOf } from "@maxhq/shared/push/push";

/** The screen a push opens, and what it opens it at. */
export type PushOpen =
	| { readonly screen: "Inbox"; readonly gate: RunGateId }
	| { readonly screen: "Usage" }
	| { readonly screen: "Agent"; readonly agent: AgentId; readonly attention?: AttentionId };

/** Where a tap on the push for `target` goes. */
export const pushOpens = (target: PushTarget): PushOpen => {
	const gate = runGateOf(target);
	if (gate !== null) return { screen: "Inbox", gate };
	if (aboutAccount(target)) return { screen: "Usage" };
	const { agent, attention } = target;
	return attention ? { screen: "Agent", agent, attention } : { screen: "Agent", agent };
};
