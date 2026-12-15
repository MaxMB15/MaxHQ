// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { isAccessPush } from "@maxhq/shared/push/push";

import { answersInPlace, pushCategories, RUN_GATE_CATEGORY } from "./categories";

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
		const ids = pushCategories(false)
			.filter((category) => !category.id.startsWith("action"))
			.flatMap((category) => category.actions.map((action) => action.identifier));
		expect(new Set(ids)).toEqual(
			new Set(["allow_once", "allow_for:60", "deny", "run-gate-reject"])
		);
	});

	it("gives each kind of action its buttons, with a field only for a reason or a plain value", () => {
		const buttons = (id: string) =>
			pushCategories(false)
				.find((category) => category.id === id)!
				.actions.map((action) => [action.identifier, action.buttonTitle, action.textInput]);
		const why = { placeholder: "Why not, or what to do instead", submitButtonTitle: "Send" };
		const remind = ["action-remind", "Remind me in 1 hour", undefined];
		expect(buttons("action")).toEqual([
			["action-done", "Done", undefined],
			remind,
			["action-cant", "Can't do it…", why],
		]);
		expect(buttons("action-value")).toEqual([
			["action-send", "Send", { placeholder: "Your answer", submitButtonTitle: "Send" }],
			remind,
			["action-cant", "Can't do it…", why],
		]);
		// A secret is never typed in a notification, so it only opens the app.
		expect(buttons("action-secret")).toEqual([
			["action-open", "Open to enter", undefined],
			remind,
		]);
		expect(buttons("action-optional")).toEqual([
			["action-done", "Done", undefined],
			["action-fallback", "Use the fallback now", undefined],
			remind,
		]);
	});

	it("gives a run that waits for your review Reject only, so approving takes its card", () => {
		const gate = pushCategories(false).find((category) => category.id === RUN_GATE_CATEGORY);
		expect(gate!.actions.map((action) => [action.identifier, action.buttonTitle])).toEqual([
			["run-gate-reject", "Reject"],
		]);
	});

	it("waits for the unlock on every button, and opens the app where it must", () => {
		for (const opensApp of [false, true])
			for (const category of pushCategories(opensApp))
				for (const action of category.actions)
					expect(action.options).toMatchObject({
						opensAppToForeground: opensApp || action.identifier === "action-open",
						isAuthenticationRequired: true,
						isDestructive:
							action.identifier === "deny" || action.identifier === "run-gate-reject",
					});
	});

	it("answers every button in place and opens the agent otherwise", () => {
		expect(answersInPlace("deny")).toBe(true);
		expect(answersInPlace("allow_once")).toBe(true);
		expect(answersInPlace("allow_for:60")).toBe(true);
		expect(answersInPlace("run-gate-reject")).toBe(true);
		expect(answersInPlace("always")).toBe(false);
		for (const id of ["done", "send", "cant", "fallback", "remind"])
			expect(answersInPlace(`action-${id}`)).toBe(true);
		expect(answersInPlace("action-open")).toBe(false);
		expect(answersInPlace("expo.modules.notifications.actions.DEFAULT")).toBe(false);
	});
});
