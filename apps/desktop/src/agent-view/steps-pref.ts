// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The Steps of a finished turn setting: how much of a turn that's over
// conversations show.

import { savedPref } from "@/settings/saved-pref";
import { t as translate } from "@maxhq/shared/i18n";
import { stepsShownOf } from "@maxhq/shared/settings/steps";

/** The storage key. */
export const STEPS_KEY = "maxhq.steps-shown";

/** How much of a finished turn conversations show. */
export const stepsPref = savedPref(
	STEPS_KEY,
	() => translate("the finished turns setting"),
	stepsShownOf,
	(shown) => shown
);
