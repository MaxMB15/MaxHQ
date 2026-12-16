// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The Files a turn edited setting: whether the end of a turn says what its
// edit tools did to files.

import { onOffPref } from "@/settings/on-off-pref";
import { t as translate } from "@maxhq/shared/i18n";

/** The storage key. */
export const TURN_EDITS_KEY = "maxhq.turn-edits";

/** Whether conversations show the files a turn edited. */
export const turnEditsPref = onOffPref(TURN_EDITS_KEY, () => translate("the edited files setting"));
