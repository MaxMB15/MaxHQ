// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";
import fixture from "../../fixtures/release.json";
import { formatFor } from "./format";
import { releaseView, suggestedFile } from "./home";
import { parseRelease } from "./release";

const view = (names?: string[]) =>
	releaseView(
		parseRelease(
			names
				? { ...fixture, assets: fixture.assets.filter((a) => names.includes(a.name)) }
				: fixture,
			"Example-User/MaxHQ"
		),
		formatFor("en")
	);

const nameFor = (detected: Parameters<typeof suggestedFile>[1], names?: string[]) =>
	suggestedFile(view(names), detected)?.file.name ?? null;

describe("suggestedFile", () => {
	it("offers the Apple silicon DMG before it knows the system", () => {
		expect(nameFor(null)).toBe("MaxHQ_aarch64.dmg");
		expect(nameFor({ system: "macos", arch: null })).toBe("MaxHQ_aarch64.dmg");
		expect(nameFor({ system: null, arch: null })).toBe("MaxHQ_aarch64.dmg");
	});

	it("offers the visitor's own installer for their processor", () => {
		expect(nameFor({ system: "macos", arch: "x64" })).toBe("MaxHQ_x64.dmg");
		expect(nameFor({ system: "windows", arch: "x64" })).toBe("MaxHQ_x64-setup.exe");
		expect(nameFor({ system: "windows", arch: "arm64" })).toBe("MaxHQ_aarch64-setup.exe");
		expect(nameFor({ system: "linux", arch: null })).toBe("MaxHQ_x64.AppImage");
		expect(nameFor({ system: "linux", arch: "arm64" })).toBe("MaxHQ_aarch64.AppImage");
		expect(nameFor({ system: "android", arch: "arm64" })).toBe("MaxHQ.apk");
	});

	it("offers nothing for an iPhone or a system the release has no file for", () => {
		expect(nameFor({ system: "iphone", arch: null })).toBeNull();
		expect(nameFor({ system: "android", arch: null }, ["MaxHQ_aarch64.dmg"])).toBeNull();
	});

	it("falls back to the system's other processor when one is missing", () => {
		expect(nameFor({ system: "windows", arch: "arm64" }, ["MaxHQ_x64-setup.exe"])).toBe(
			"MaxHQ_x64-setup.exe"
		);
	});
});
