// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { isAccessPush } from "@maxhq/shared/push/push";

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

	it("gives an access request Allow once, For 1 hour and Deny", () => {
		const access = pushCategories(false).find((category) => category.id === "agent-access");
		expect(access!.actions.map((action) => [action.identifier, action.buttonTitle])).toEqual([
			["allow_once", "Allow once"],
			["allow_for:60", "For 1 hour"],
			["deny", "Deny"],
		]);
		// The category's buttons are the choices that mark an access push.
		expect(
			isAccessPush(
				access!.actions.map((action) => ({
					id: action.identifier,
					label: action.buttonTitle,
					kind: "allow_once" as const,
				}))
			)
		).toBe(true);
	});

	it("never offers Always from a notification", () => {
		const ids = pushCategories(false).flatMap((category) =>
			category.actions.map((action) => action.identifier)
		);
		expect(new Set(ids)).toEqual(new Set(["allow_once", "allow_for:60", "deny"]));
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

	it("answers every button in place and opens the agent otherwise", () => {
		expect(answersInPlace("deny")).toBe(true);
		expect(answersInPlace("allow_once")).toBe(true);
		expect(answersInPlace("allow_for:60")).toBe(true);
		expect(answersInPlace("always")).toBe(false);
		expect(answersInPlace("expo.modules.notifications.actions.DEFAULT")).toBe(false);
	});
});
