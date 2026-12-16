// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The Port prompts setting on this phone: whether an agent's feed offers to
// forward the ports its processes start listening on.

import { onOffPref } from "../settings/on-off-pref";

/** Whether this phone shows port prompts. */
export const portPrompts = onOffPref("port-prompts.txt");
