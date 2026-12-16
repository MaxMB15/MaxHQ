// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The Files a turn edited setting on this phone: whether the end of a turn
// says what its edit tools did to files.

import { onOffPref } from "../settings/on-off-pref";

/** Whether this phone shows the files a turn edited. */
export const turnEditsPref = onOffPref("turn-edits.txt");
