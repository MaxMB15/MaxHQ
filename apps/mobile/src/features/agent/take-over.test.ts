// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { MANUAL_NOTE, type OutsideOffer } from "@maxhq/shared/agent-view/outside";

import { gatedOffer } from "./take-over";

const words = (offer: OutsideOffer): string | null =>
	offer.kind === "off" ? offer.why.map((part) => part.text).join("") : null;

describe("taking a terminal session over from the phone", () => {
	it("is offered while the device lets the phone do everything", () => {
		expect(gatedOffer({ kind: "take_over" }, true, MANUAL_NOTE)).toEqual({ kind: "take_over" });
	});

	it("is off with the switch off, and says where that is and what still works", () => {
		const offer = gatedOffer({ kind: "take_over" }, false, MANUAL_NOTE);
		expect(offer).toMatchObject({ kind: "off", button: "take_over" });
		expect(words(offer)).toMatch(
			/turn on Let this phone do everything.*under Phones\. Or quit it in the terminal yourself with \/exit/
		);
	});

	it("leaves what needs no switch alone: stop waiting, and continue once the terminal let go", () => {
		const offers: OutsideOffer[] = [
			{ kind: "taking" },
			{ kind: "continue" },
			{ kind: "off", button: "continue", why: [] },
		];
		for (const offer of offers) expect(gatedOffer(offer, false, MANUAL_NOTE)).toBe(offer);
	});
});
