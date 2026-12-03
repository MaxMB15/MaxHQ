// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";
import { detect, systemOf } from "./detect";

const UA = {
	mac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
	windows:
		"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
	linuxArm: "Mozilla/5.0 (X11; Linux aarch64; rv:140.0) Gecko/20100101 Firefox/140.0",
	linux: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
	android:
		"Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36",
	iphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
	chromebook:
		"Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
};

describe("detect", () => {
	it("tells each system apart, Android before Linux and an iPad posing as a Mac", () => {
		expect(systemOf(UA.mac, 0)).toBe("macos");
		expect(systemOf(UA.mac, 5)).toBe("iphone");
		expect(systemOf(UA.windows, 0)).toBe("windows");
		expect(systemOf(UA.linux, 0)).toBe("linux");
		expect(systemOf(UA.android, 5)).toBe("android");
		expect(systemOf(UA.iphone, 5)).toBe("iphone");
		expect(systemOf(UA.chromebook, 0)).toBeNull();
		expect(systemOf("curl/8.0", 0)).toBeNull();
	});

	it("takes the architecture from the user agent, and the browser's hint over it", async () => {
		expect(await detect({ userAgent: UA.linuxArm })).toEqual({
			system: "linux",
			arch: "arm64",
		});
		expect(await detect({ userAgent: UA.windows })).toEqual({ system: "windows", arch: "x64" });
		// Every Mac browser says Intel, so only the hint can tell.
		expect(await detect({ userAgent: UA.mac })).toEqual({ system: "macos", arch: null });
		const arm = { getHighEntropyValues: async () => ({ architecture: "arm" }) };
		expect(await detect({ userAgent: UA.mac, userAgentData: arm })).toEqual({
			system: "macos",
			arch: "arm64",
		});
	});

	it("keeps the user agent's answer when the browser refuses the hint", async () => {
		const refuses = {
			getHighEntropyValues: async () => {
				throw new Error("NotAllowedError");
			},
		};
		expect(await detect({ userAgent: UA.windows, userAgentData: refuses })).toEqual({
			system: "windows",
			arch: "x64",
		});
	});
});
