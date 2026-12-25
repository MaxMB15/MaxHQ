// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Signing in to GitHub as you on one device, for merges and approvals.
// The device asks GitHub for a code through its App's device flow, you
// enter it on GitHub, and the sign-in is done once that device's
// `github_user` login shows up on the state stream. The Mac and the phone
// both run it from here and only draw it their own way.

import { useCallback, useRef, useState } from "react";

import type { DeviceId, Timestamp } from "../bindings";
import type { ActionResult, DataSource } from "../data/source";
import {
	CODE_CHECK_MS,
	type CodeAnswer,
	type CodeFailed,
	codeFrom,
	codeShown,
	type CodeShown,
	type DeviceCode,
	useCodeCheck,
} from "../forge/device-code";
import { t } from "../i18n";
import { useNow } from "../lib/clock";
import { githubLoginOn, type SignInDevice } from "../pulls/devices";
import type { ViewState } from "../view/replica";
import { heldOf } from "./logins";

/** GitHub's page for a device code sign-in, the only one the app opens for it. */
const DEVICE_PAGE = "https://github.com/login/device";

/** Where GitHub lists the Apps you authorized, to revoke one there. */
export const AUTHORIZED_APPS_URL = "https://github.com/settings/apps/authorizations";

/** A GitHub App's settings page, where Enable Device Flow is ticked. */
export const appSettingsUrl = (slug: string): string => `https://github.com/settings/apps/${slug}`;

/** The slug of the GitHub App a device holds, if it holds one GitHub named. */
export const appSlugOn = (view: ViewState, device: DeviceId): string | null =>
	heldOf(view, "github_app").find((c) => c.device === device)?.kind.slug ?? null;

/**
 * The device the picker starts on: the first that holds a GitHub App, since
 * it signs in through its own, else the first there is.
 */
export const defaultHolder = (
	view: ViewState,
	devices: readonly SignInDevice[]
): DeviceId | undefined =>
	(
		devices.find((d) => heldOf(view, "github_app").some((c) => c.device === d.device)) ??
		devices[0]
	)?.device;

/** Where a GitHub sign-in stands, for the page. */
export type GithubSignInState =
	| { readonly state: "idle" }
	| { readonly state: "starting"; readonly device: DeviceId }
	| CodeShown
	/** The device holds your sign-in now. */
	| { readonly state: "done"; readonly device: DeviceId; readonly login: string }
	| CodeFailed;

/** What the hook keeps between the device's answers. */
export type Started =
	| { readonly state: "idle" }
	| { readonly state: "starting"; readonly device: DeviceId }
	| CodeAnswer;

/** How often a waiting sign-in asks its device whether GitHub refused it. */
export const SIGN_IN_CHECK_MS = CODE_CHECK_MS;

/**
 * What the device's answer to a begin means: a code to enter, or why
 * not. `before` is when the device stored the login it held already.
 */
export const startedFrom = (
	result: ActionResult,
	device: DeviceId,
	before: Timestamp | null
): Started =>
	codeFrom(result, device, before, (page) =>
		// GitHub's device sign-in page, not another page there such as an app's consent.
		page === DEVICE_PAGE ? null : t("The device named a page that isn't GitHub's sign-in page.")
	);

/**
 * Where a sign-in stands at `now`: done once the device stored a new
 * login, expired once the code's time ran out, else as it started.
 */
export const signInStateOf = (
	started: Started,
	view: ViewState,
	now: number
): GithubSignInState => {
	if (started.state !== "waiting") return started;
	const { device, before } = started.code;
	const held = githubLoginOn(view, device);
	if (held && held.storedAt !== before) return { state: "done", device, login: held.login };
	return codeShown(started.code, now);
};

/** The calls a GitHub sign-in makes. */
export type GithubSignInSource = Pick<
	DataSource,
	"beginGithubSignIn" | "checkGithubSignIn" | "cancelGithubSignIn"
>;

/**
 * Signs you in to GitHub on a device you pick. `begin` asks it for a code
 * to enter on GitHub, and a code GitHub turned down says why.
 */
export const useGithubSignIn = (source: GithubSignInSource, view: ViewState) => {
	const [started, setStarted] = useState<Started>({ state: "idle" });
	// Each begin and cancel counts up, so an answer that comes back after
	// you canceled or began again changes nothing.
	const asked = useRef(0);
	const now = useNow(1000);

	const begin = async (device: DeviceId) => {
		const id = ++asked.current;
		const before = githubLoginOn(view, device)?.storedAt ?? null;
		setStarted({ state: "starting", device });
		const result = await source.beginGithubSignIn(device, null);
		if (asked.current === id) setStarted(startedFrom(result, device, before));
	};

	const refused = useCallback(
		({ device, signIn }: DeviceCode, reason: string) =>
			setStarted((now) =>
				now.state === "waiting" && now.code.signIn === signIn
					? { state: "failed", device, reason }
					: now
			),
		[]
	);
	useCodeCheck(
		started.state === "waiting" ? started.code : null,
		source.checkGithubSignIn,
		refused
	);

	/** Stops waiting for the code, and has the device forget it. */
	const cancel = async () => {
		asked.current += 1;
		if (started.state === "waiting") {
			await source.cancelGithubSignIn(started.code.device, started.code.signIn);
		}
		setStarted({ state: "idle" });
	};

	return { state: signInStateOf(started, view, now), begin, cancel };
};
