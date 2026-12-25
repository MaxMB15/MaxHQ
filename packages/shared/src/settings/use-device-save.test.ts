// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { device, entities } from "../test/build";
import { applySnapshot } from "../view/replica";
import { deviceSettingsOf } from "./device-settings";
import { filledPictures, withLimit } from "./pictures";
import { shownFields } from "./use-device-save";

const view = applySnapshot({
	seq: 1,
	entities: entities({ devices: [device({ id: "dev-box" })] }),
});

describe("shownFields", () => {
	const current = deviceSettingsOf(view, "dev-box");
	const picked = { ...current, auto_settle_days: 9 };

	it("shows what you picked while the device still has what it had", () => {
		expect(shownFields({ fields: picked, from: current }, current)).toBe(picked);
		expect(shownFields(null, current)).toBe(current);
	});

	it("shows the device's once it changes", () => {
		const moved = { ...current, placement: "prefer" as const };
		expect(shownFields({ fields: picked, from: current }, moved)).toBe(moved);
	});

	it("shows a picture limit you picked until the device's pictures change", () => {
		const pictures = filledPictures(current.pictures);
		expect(pictures.fit).toBe(true);
		const limit = { ...current, pictures: withLimit(pictures, "codex", "long_edge", 1024) };
		expect(shownFields({ fields: limit, from: current }, current)).toBe(limit);
		const off = { ...current, pictures: { ...pictures, fit: false } };
		expect(shownFields({ fields: limit, from: current }, off)).toBe(off);
	});
});
