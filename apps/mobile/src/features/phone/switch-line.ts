// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The words for an action a device takes from a phone only with Let this
// phone do everything, apart from any component, so a sheet's page can be
// put together and tested without drawing it.

import { tc } from "../macs/wording";

/** The chip on a choice that's grayed out while the switch is off. */
export const NEEDS_SWITCH = "Needs the switch";

/** The line that says where to turn the switch on. */
export const switchLine = (): string =>
	tc(
		"To do this from the phone, turn on Let this phone do everything for this device in the Mac's Settings, under Phones."
	);
