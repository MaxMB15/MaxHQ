// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The words for an action a device takes from a phone only with Let this
// phone do everything, apart from any component, so a sheet's page can be
// put together and tested without drawing it.

import { t } from "@maxhq/shared/i18n";

import type { Choice, SheetPage } from "../../ui/choose-sheet";
import { tc } from "../macs/wording";

/** The chip on a choice that's grayed out while the switch is off. */
export const NEEDS_SWITCH = "Needs the switch";

/** The line that says where to turn the switch on. */
export const switchLine = (): string =>
	tc(
		"To do this from the phone, turn on Let this phone do everything for this device in the Mac's Settings, under Phones."
	);

/** `choice` as it is while its device `lets` this phone, or grayed out with the chip. */
export const gatedChoice = (choice: Choice, lets: boolean): Choice =>
	lets ? choice : { ...choice, disabled: true, note: t(NEEDS_SWITCH) };

/**
 * A sheet's page with one choice that needs the switch. While it's off, the
 * choice is grayed out and the footer says where to turn the switch on.
 */
export const gatedPage = (title: string, choice: Choice, lets: boolean): SheetPage => ({
	title,
	sections: [{ choices: [gatedChoice(choice, lets)] }],
	...(lets ? {} : { footer: switchLine() }),
});
