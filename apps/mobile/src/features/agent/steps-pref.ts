// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The Steps of a finished turn setting on this phone: how much of a turn
// that's over the feed shows.

import { stepsShownOf } from "@maxhq/shared/settings/steps";

import { savedPref } from "../settings/saved-pref";

/** How much of a finished turn this phone shows. */
export const stepsPref = savedPref("steps-shown.txt", stepsShownOf, (shown) => shown);
