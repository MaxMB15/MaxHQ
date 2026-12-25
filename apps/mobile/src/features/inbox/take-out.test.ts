// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { Entity } from "@maxhq/shared/bindings";
import { applySnapshot } from "@maxhq/shared/view/replica";

import { gatedPage } from "../phone/switch-line";
import { letsTakeOut } from "./take-out";

const list = (device: string, ...projects: string[]): Entity => ({
	entity: "hidden_projects",
	device,
	projects: [],
	own: projects.map((project) => ({ project, at: 0 })),
});

const view = applySnapshot({
	seq: 1,
	entities: [list("mac", "comet"), list("box", "comet", "lab"), list("pc")],
});

describe("taking a project out of yours from the phone", () => {
	it("needs the switch on each device that names it", () => {
		expect(letsTakeOut(view, "comet", (device) => device === "mac")).toBe(false);
		expect(letsTakeOut(view, "lab", (device) => device === "mac")).toBe(false);
		expect(letsTakeOut(view, "lab", (device) => device === "box")).toBe(true);
		expect(letsTakeOut(view, "comet", (device) => device !== "pc")).toBe(true);
	});

	it("is grayed out while it's off, and says where that is", () => {
		const page = gatedPage("Comet", { label: "Move to Other places", pick: () => {} }, false);
		expect(page.sections[0]!.choices[0]).toMatchObject({
			disabled: true,
			note: "Needs the switch",
		});
		expect(page.footer).toMatch(/turn on Let this phone do everything/);
	});
});
