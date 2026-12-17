// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Which phone a build on sample data is. It's none, and every sample device
// takes everything from it, unless EXPO_PUBLIC_MAXHQ_SWITCH is "off": then
// it's the sample phone, which no device lets do everything, so the screens
// show what they say with that switch off. A build on the phone's core has
// a phone of its own and never asks here.

import type { PhoneId } from "@maxhq/shared/bindings";
import { SAMPLE_PHONE } from "@maxhq/shared/data/mock-phones";

/** The sample phone's ID while the build asks for its switch off. */
export const samplePhone = (): PhoneId | null =>
	process.env.EXPO_PUBLIC_MAXHQ_DATA === "mock" && process.env.EXPO_PUBLIC_MAXHQ_SWITCH === "off"
		? SAMPLE_PHONE
		: null;
