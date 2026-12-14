// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The pages Settings lists under Logins on the phone: the logins, with
// GitLab's sign-ins after GitHub's, then Android pushes beside phone
// pushes. The desktop shows the Firebase key on its Phones tab, next to
// the APNs key, rather than as a login; the phone has no Phones tab, so
// the key gets a page beside the APNs key's.

import {
	FCM_STEPS,
	LOGIN_HINT,
	LOGIN_STEPS,
	type LoginSteps,
	PHONE_LOGIN_PAGES,
	type PhoneLoginPage,
} from "@maxhq/shared/settings/login-steps";

import { GITLAB_STEPS } from "./gitlab-steps";

/** A page under Logins: a login, GitLab's sign-ins, or the Firebase key's. */
export type SignInPage = PhoneLoginPage | "gitlab" | "fcm";

/** The pages, in the order Settings lists them. */
export const SIGN_IN_PAGES: readonly SignInPage[] = [
	...PHONE_LOGIN_PAGES.flatMap((page): SignInPage[] =>
		page === "github" ? [page, "gitlab"] : [page]
	),
	"fcm",
];

/** A page's title and steps. */
export const stepsOf = (page: SignInPage): LoginSteps =>
	page === "fcm" ? FCM_STEPS : page === "gitlab" ? GITLAB_STEPS : LOGIN_STEPS[page];

/** The line under a page's name in Settings and over the page. */
export const hintOf = (page: SignInPage): string =>
	page === "fcm" ? FCM_STEPS.hint : page === "gitlab" ? GITLAB_STEPS.hint : LOGIN_HINT[page];
