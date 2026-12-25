// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A setting of this phone's that's on until you turn it off, such as Port
// prompts.

import { readOnOff, writeOnOff } from "@maxhq/shared/settings/on-off";

import { savedPref } from "./saved-pref";

/** The setting kept in the file `name`. */
export const onOffPref = (name: string) => savedPref<boolean>(name, readOnOff, writeOnOff);
