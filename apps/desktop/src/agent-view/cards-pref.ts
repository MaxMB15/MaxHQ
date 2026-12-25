// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The Cards over the conversation setting: whether the cards at the ends of
// a conversation float over it, the default, or each end has a strip.

import { onOffPref } from "@/settings/on-off-pref";
import { t as translate } from "@maxhq/shared/i18n";

/** The storage key. */
export const FLOATING_CARDS_KEY = "maxhq.floating-cards";

/** Whether the cards float over conversations. */
export const floatingCards = onOffPref(FLOATING_CARDS_KEY, () =>
	translate("the setting for cards over the conversation")
);
