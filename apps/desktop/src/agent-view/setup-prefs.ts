// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The failed setup commands whose line above the composer you dismissed.
// They live in localStorage, so a line you dismissed stays away after a
// restart.

import { storageAt } from "@/lib/window-storage";
import { createDismissedSetups } from "@maxhq/shared/agent-view/use-setup";

/** The ones you dismissed, in every window. */
export const dismissedSetups = createDismissedSetups(storageAt("maxhq.dismissed-setups"));
