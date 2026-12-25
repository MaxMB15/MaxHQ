// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What the banner of a session in a terminal offers on the phone. Taking it
// over stops the terminal's CLI, which a device does only for a phone it
// lets do everything. No React Native here, so the tests use it.

import type { NotePart, OutsideOffer } from "@maxhq/shared/agent-view/outside";

import { switchLine } from "../phone/switch-line";

/**
 * `offer` as it is while the device `lets` this phone. Or else Take over is
 * off, and says where to turn the switch on, and how to go on `byHand`,
 * which needs no switch.
 */
export const gatedOffer = (
	offer: OutsideOffer,
	lets: boolean,
	byHand: readonly NotePart[]
): OutsideOffer =>
	lets || offer.kind !== "take_over"
		? offer
		: {
				kind: "off",
				button: "take_over",
				why: [{ text: `${switchLine()} ` }, ...byHand],
			};
