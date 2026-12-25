// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// How the Changes panes draw diffs, picked at the top of a pane and kept for
// every pane on this device: in one column until you turn that off.

import { onOffPref } from "@/settings/on-off-pref";
import { t as translate } from "@maxhq/shared/i18n";

/** Whether diffs go in one column rather than side by side. */
export const oneColumnPref = onOffPref("maxhq.changes-one-column", () =>
	translate("the diff's layout")
);
