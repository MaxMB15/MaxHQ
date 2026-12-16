// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The Port prompts setting: whether agent views offer to forward or open
// the ports agents start listening on.

import { onOffPref } from "@/settings/on-off-pref";
import { t as translate } from "@maxhq/shared/i18n";

/** The storage key. */
export const PORT_PROMPTS_KEY = "maxhq.port-prompts";

/** Whether agent views show port prompts. */
export const portPrompts = onOffPref(PORT_PROMPTS_KEY, () => translate("the port prompts setting"));
