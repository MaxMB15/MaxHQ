// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// How each Android channel alerts, apart from the notification module so
// it can be tested. Prompts sound, show over the screen and ask to sound
// through Do Not Disturb. A run that waits for your review sounds and
// shows over the screen too, as it's time-sensitive on an iPhone, but
// leaves Do Not Disturb alone: it can wait the minutes until you look.
// The other kinds arrive quietly.

import type { PushKind } from "@maxhq/shared/bindings";

/** The channel of the pushes that wait on you, which a button's stand-in note uses too. */
export const PROMPT_CHANNEL: PushKind = "needs_input";

/** The channel of the pushes about runs that wait for your review. */
export const RUN_GATE_CHANNEL: PushKind = "run_gate";

/** How a channel alerts: loud or quiet, and whether through Do Not Disturb. */
export type ChannelLook = {
	readonly loud: boolean;
	readonly throughDnd: boolean;
};

/** How the channel of `kind` alerts. */
export const channelLook = (kind: PushKind): ChannelLook => ({
	loud: kind === PROMPT_CHANNEL || kind === RUN_GATE_CHANNEL,
	throughDnd: kind === PROMPT_CHANNEL,
});
