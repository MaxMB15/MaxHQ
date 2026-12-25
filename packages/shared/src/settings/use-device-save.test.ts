// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { cliModeChange } from "../fleet/clis";
import { device, link } from "../test/build";
import { applySnapshot } from "../view/replica";
import { deviceSettingsOf } from "./device-settings";
import { filledPictures, withLimit } from "./pictures";
import { shownFields, withPick } from "./use-device-save";

const had = deviceSettingsOf(
	applySnapshot({
		seq: 1,
		entities: [
			{ entity: "device_link", ...link({ id: "a" }) },
			{ entity: "device", ...device({ id: "dev-a" }) },
		],
	}),
	"dev-a"
);

describe("picks the device hasn't answered yet", () => {
	const claude = { ...had, ...cliModeChange(had, true, "claude", "off") };
	const both = { ...claude, ...cliModeChange(claude, true, "codex", "ask") };
	const once = withPick(null, had, claude);
	const twice = withPick(once, had, both);

	it("show in place of what the device had", () => {
		expect(shownFields(null, had)).toBe(had);
		expect(shownFields(once, had)).toBe(claude);
		expect(shownFields(twice, had)).toBe(both);
	});

	it("stay while it still reports the pick before the last", () => {
		expect(shownFields(twice, claude)).toBe(both);
		// A third pick made then still holds the second.
		const third = withPick(twice, claude, { ...both, auto_settle_days: 9 });
		expect(shownFields(third, both).auto_settle_days).toBe(9);
		expect(shownFields(third, both).cli_updates.codex).toBe("ask");
	});

	it("go once it reports something else, such as a change made elsewhere", () => {
		const elsewhere = { ...had, auto_settle_days: 3 };
		expect(shownFields(twice, elsewhere)).toBe(elsewhere);
		expect(withPick(twice, elsewhere, both).passed).toEqual([elsewhere]);
	});

	it("hold a picture limit until the device's pictures change", () => {
		const pictures = filledPictures(had.pictures);
		const limit = { ...had, pictures: withLimit(pictures, "codex", "long_edge", 1024) };
		const picked = withPick(null, had, limit);
		expect(shownFields(picked, had)).toBe(limit);
		const off = { ...had, pictures: { ...pictures, fit: false } };
		expect(shownFields(picked, off)).toBe(off);
	});
});
