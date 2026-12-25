// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Where a tap on a push goes, apart from the navigation so it can be
// tested: a run that waits for your review opens the inbox at its card, a
// notice about an account opens Usage, a device's restart opens the list
// of the agents it cut off, an agent CLI's update opens the CLIs with that
// device's first, a disk that runs short opens its device, new commits on a
// PR that merges by itself open the PR, and anything else opens its agent,
// at the prompt it's about when it's about one.

import type {
	AgentId,
	AttentionId,
	DeviceId,
	MergeWaitId,
	RunGateId,
} from "@maxhq/shared/bindings";
import { cliUpdateOfPush } from "@maxhq/shared/notices/cli-update";
import { lowDiskOfPush } from "@maxhq/shared/notices/low-disk";
import { restartOfPush } from "@maxhq/shared/notices/restart";
import { mergeWaitOfPush } from "@maxhq/shared/pulls/waits";
import { aboutAccount, type PushTarget, runGateOf } from "@maxhq/shared/push/push";

/** The screen a push opens, and what it opens it at. */
export type PushOpen =
	| { readonly screen: "Inbox"; readonly gate: RunGateId }
	| { readonly screen: "Usage" }
	| { readonly screen: "Restart"; readonly device: DeviceId }
	| { readonly screen: "Clis"; readonly device: DeviceId }
	| { readonly screen: "Device"; readonly device: DeviceId }
	| { readonly screen: "MergeWait"; readonly wait: MergeWaitId }
	| { readonly screen: "Agent"; readonly agent: AgentId; readonly attention?: AttentionId };

/** Where a tap on the push for `target` goes. */
export const pushOpens = (target: PushTarget): PushOpen => {
	const gate = runGateOf(target);
	if (gate !== null) return { screen: "Inbox", gate };
	const device = restartOfPush(target.agent);
	if (device !== null) return { screen: "Restart", device };
	const updated = cliUpdateOfPush(target.agent);
	if (updated !== null) return { screen: "Clis", device: updated };
	const low = lowDiskOfPush(target.agent);
	if (low !== null) return { screen: "Device", device: low };
	const wait = mergeWaitOfPush(target.agent);
	if (wait !== null) return { screen: "MergeWait", wait };
	if (aboutAccount(target)) return { screen: "Usage" };
	const { agent, attention } = target;
	return attention ? { screen: "Agent", agent, attention } : { screen: "Agent", agent };
};
