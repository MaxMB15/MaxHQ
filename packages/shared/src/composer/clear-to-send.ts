// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Whether a message may go now. While the agent's device is still being
// reached, as right after the phone's app opens, the message waits for it.
// Send now skips the prompt on screen, so after such a wait it goes only
// while the agent still waits on that same prompt, and never past one you
// haven't seen.

import { requestChanged } from "../agent-view/send-answer";
import type { AgentId, AttentionId, DeviceId, SendMode } from "../bindings";
import { LINK_PATIENCE_MS } from "../data/patience";
import { SYNC_GRACE_MS } from "../status/reach";
import { attentionOf, deviceName, isConnected } from "../view/select";
import type { ViewStore } from "../view/store";

import { failureOf } from "./send";

const connects = (view: ViewStore, device: DeviceId, patience: number): Promise<boolean> =>
	new Promise((resolve) => {
		const end = (up: boolean) => {
			clearTimeout(timer);
			stop();
			resolve(up);
		};
		const timer = setTimeout(() => end(false), patience);
		const stop = view.subscribe((state) => {
			if (isConnected(state.view, device)) end(true);
		});
	});

/** Waits until a message to `agent` can go as `mode` says. Gives why it can't, or null. */
export const clearToSend = async (
	store: ViewStore,
	agent: AgentId,
	device: DeviceId,
	mode: SendMode,
	patience: number = LINK_PATIENCE_MS
): Promise<string | null> => {
	const viewNow = () => store.getState().view;
	if (isConnected(viewNow(), device)) return null;
	const prompt = (): AttentionId | null => {
		const found = viewNow().tables.agent.get(agent);
		return (found && attentionOf(viewNow(), found)?.id) ?? null;
	};
	const seen = prompt();
	if (!(await connects(store, device, patience))) {
		return failureOf(
			{
				status: "error",
				error: { kind: "not_connected", device: deviceName(viewNow(), device) },
			},
			"send"
		);
	}
	if (mode !== "interrupt") return null;
	// What the device holds comes in a moment after its link is up.
	await new Promise<void>((done) => setTimeout(done, SYNC_GRACE_MS));
	return prompt() === seen ? null : requestChanged();
};
