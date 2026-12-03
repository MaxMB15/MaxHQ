// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { PICTURE_DEFAULTS, PICTURE_SETTINGS_SINCE } from "../bindings";
import { entities, link } from "../test/build";
import { applySnapshot } from "../view/replica";

import {
	filledPictures,
	keepsPictureSettings,
	limitFrom,
	limitValue,
	longEdgeOptions,
	PICTURE_VENDORS,
	pictureVendorLabel,
	samePictures,
	sizeCapOptions,
	withLimit,
} from "./pictures";

describe("picture settings", () => {
	it("fit by default, with no limit set", () => {
		const filled = filledPictures(null);
		expect(filled.fit).toBe(true);
		expect(PICTURE_VENDORS.map((vendor) => filled[vendor])).toEqual(
			PICTURE_VENDORS.map(() => ({}))
		);
		expect(filledPictures({ fit: false, codex: { long_edge: 1024 } })).toMatchObject({
			fit: false,
			codex: { long_edge: 1024 },
			claude: {},
		});
	});

	it("list every vendor maxd knows, product names as they are", () => {
		expect(PICTURE_VENDORS).toEqual(PICTURE_DEFAULTS.map((entry) => entry.vendor));
		expect(PICTURE_VENDORS.map(pictureVendorLabel)).toEqual([
			"Claude Code",
			"Codex",
			"Cursor",
			"Cloud services",
			"Local models",
			"Other agents",
		]);
	});

	it("offer Default with the vendor's own number first", () => {
		const claude = PICTURE_DEFAULTS.find((entry) => entry.vendor === "claude")!;
		const edges = longEdgeOptions("claude", {});
		expect(edges[0]).toEqual({
			value: "default",
			label: `Default (${claude.long_edge.toLocaleString("en")} px)`,
		});
		expect(edges.map((option) => option.value)).toContain("2000");
		const caps = sizeCapOptions("other", {});
		expect(caps[0]?.label).toBe("Default (3.75 MB)");
		expect(caps.map((option) => option.label)).toContain("20 MB");
	});

	it("keep a number set elsewhere among the picks, in order", () => {
		const edges = longEdgeOptions("codex", { long_edge: 3000 });
		const values = edges.slice(1).map((option) => Number(option.value));
		expect(values).toContain(3000);
		expect(values).toEqual([...values].sort((a, b) => a - b));
	});

	it("go between picker values and numbers", () => {
		expect(limitValue(undefined)).toBe("default");
		expect(limitValue(null)).toBe("default");
		expect(limitValue(2048)).toBe("2048");
		expect(limitFrom("default")).toBeNull();
		expect(limitFrom("2048")).toBe(2048);
		expect(limitFrom("-1")).toBeNull();
	});

	it("change one limit and drop it again for Default", () => {
		const start = filledPictures(null);
		const set = withLimit(start, "cursor", "size_kb", 2000);
		expect(set.cursor).toEqual({ size_kb: 2000 });
		expect(samePictures(set, start)).toBe(false);
		const back = withLimit(set, "cursor", "size_kb", null);
		expect(back.cursor).toEqual({});
		expect(samePictures(back, start)).toBe(true);
		expect(samePictures({ ...start, fit: false }, start)).toBe(false);
	});

	it("are kept only by a maxd that knows them", () => {
		const view = applySnapshot({
			seq: 1,
			entities: entities({
				links: [
					link({ id: "new", protocol: PICTURE_SETTINGS_SINCE }),
					link({ id: "old", protocol: PICTURE_SETTINGS_SINCE - 1 }),
				],
			}),
		});
		expect(keepsPictureSettings(view, "dev-new")).toBe(true);
		expect(keepsPictureSettings(view, "dev-old")).toBe(false);
		expect(keepsPictureSettings(view, "dev-missing")).toBe(false);
	});
});
