// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import {
	FCM_STEPS,
	LOGIN_HINT,
	LOGIN_STEPS,
	PHONE_LOGIN_PAGES,
} from "@maxhq/shared/settings/login-steps";

import { hintOf, SIGN_IN_PAGES, stepsOf } from "./sign-in-pages";

describe("SIGN_IN_PAGES", () => {
	it("lists the phone's logins, then the Firebase key's page after the APNs key's", () => {
		expect(SIGN_IN_PAGES).toEqual([...PHONE_LOGIN_PAGES, "fcm"]);
		expect(SIGN_IN_PAGES.indexOf("fcm")).toBe(SIGN_IN_PAGES.indexOf("apns") + 1);
	});
});

describe("stepsOf and hintOf", () => {
	it("give the Firebase steps and hint for its page", () => {
		expect(stepsOf("fcm").title).toBe(FCM_STEPS.title);
		expect(stepsOf("fcm").steps).toEqual(FCM_STEPS.steps);
		expect(hintOf("fcm")).toBe(FCM_STEPS.hint);
	});

	it("give each login's own steps and hint", () => {
		for (const page of PHONE_LOGIN_PAGES) {
			expect(stepsOf(page).title).toBe(LOGIN_STEPS[page].title);
			expect(hintOf(page)).toBe(LOGIN_HINT[page]);
		}
	});
});
