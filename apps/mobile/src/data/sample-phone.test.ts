// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { afterEach, describe, expect, it, vi } from "vitest";

import { DEVBOX, MAC, mockEntities } from "@maxhq/shared/data/mock-view";
import { mockPhone, SAMPLE_PHONE } from "@maxhq/shared/data/mock-phones";
import { letsPhone } from "@maxhq/shared/settings/phones";
import { applySnapshot } from "@maxhq/shared/view/replica";

import { samplePhone } from "./sample-phone";

afterEach(() => vi.unstubAllEnvs());

describe("samplePhone", () => {
	it("is the sample phone only on sample data with the switch off", () => {
		const build = (data: string, off: string) => {
			vi.stubEnv("EXPO_PUBLIC_MAXHQ_DATA", data);
			vi.stubEnv("EXPO_PUBLIC_MAXHQ_SWITCH", off);
			return samplePhone();
		};
		expect(build("mock", "off")).toBe(SAMPLE_PHONE);
		expect(build("mock", "")).toBeNull();
		expect(build("", "off")).toBeNull();
	});

	it("names a phone that no sample device lets do everything", () => {
		const now = Date.now();
		const view = applySnapshot({ seq: 1, entities: [...mockEntities(now), mockPhone(now)] });
		for (const device of [MAC, DEVBOX])
			expect(letsPhone(view, SAMPLE_PHONE, device)).toBe(false);
	});
});
