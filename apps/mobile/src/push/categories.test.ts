// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { answersInPlace, pushCategories } from "./categories";

describe("pushCategories", () => {
	it("gives a permission push Deny, and a reach request Allow once and Deny", () => {
		const [permission, reach] = pushCategories(false);
		expect(permission!.id).toBe("permission");
		expect(permission!.actions.map((action) => action.identifier)).toEqual(["deny"]);
		expect(reach!.id).toBe("agent-reach");
		expect(reach!.actions.map((action) => [action.identifier, action.buttonTitle])).toEqual([
			["allow_once", "Allow once"],
			["deny", "Deny"],
		]);
	});

	it("never offers more than once from a notification", () => {
		const ids = pushCategories(false).flatMap((category) =>
			category.actions.map((action) => action.identifier)
		);
		expect(new Set(ids)).toEqual(new Set(["allow_once", "deny"]));
	});

	it("waits for the unlock on every button, and opens the app where it must", () => {
		for (const opensApp of [false, true])
			for (const category of pushCategories(opensApp))
				for (const action of category.actions)
					expect(action.options).toMatchObject({
						opensAppToForeground: opensApp,
						isAuthenticationRequired: true,
						isDestructive: action.identifier === "deny",
					});
	});

	it("answers both buttons in place and opens the agent otherwise", () => {
		expect(answersInPlace("deny")).toBe(true);
		expect(answersInPlace("allow_once")).toBe(true);
		expect(answersInPlace("expo.modules.notifications.actions.DEFAULT")).toBe(false);
	});
});
