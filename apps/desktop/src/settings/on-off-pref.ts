// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A setting of this app's that's on until you turn it off, such as Port
// prompts.

import { readOnOff, writeOnOff } from "@maxhq/shared/settings/on-off";

import { savedPref } from "./saved-pref";

/** The setting kept under `key`. `what` names it, for when it can't be saved. */
export const onOffPref = (key: string, what: () => string) =>
	savedPref<boolean>(key, what, readOnOff, writeOnOff);
