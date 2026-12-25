// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The steps of a device code sign-in, the same for GitHub and GitLab: a
// device asks the forge for a code, you enter it on the forge's page, and
// meanwhile the device is asked now and then, so a code the forge turned
// down says why. Each forge's own file says when its sign-in is done.

import { useEffect } from "react";

import type { DeviceId, SignInId, Timestamp } from "../bindings";
import type { ActionResult } from "../data/source";
import { t } from "../i18n";
import { errorText } from "../timeline/store";

/** How often a waiting code asks its device whether the forge refused it. */
export const CODE_CHECK_MS = 2000;

/** A code waiting to be entered on the forge's page. */
export type DeviceCode = {
	readonly device: DeviceId;
	readonly signIn: SignInId;
	readonly userCode: string;
	readonly verificationUri: string;
	readonly expiresAt: Timestamp;
	/** When the device stored the sign-in it held before, if it held one. */
	readonly before: Timestamp | null;
};

/** Why a device gave no code, or the forge turned it down. */
export type CodeFailed = {
	readonly state: "failed";
	readonly device: DeviceId;
	readonly reason: string;
};

/** What a device's answer to a begin comes to: a code to enter, or why not. */
export type CodeAnswer = { readonly state: "waiting"; readonly code: DeviceCode } | CodeFailed;

/** A waiting code as a page shows it, or that its time ran out with no sign-in. */
export type CodeShown =
	| {
			readonly state: "waiting";
			readonly device: DeviceId;
			/** What to enter at `verificationUri`. */
			readonly userCode: string;
			readonly verificationUri: string;
			readonly expiresAt: Timestamp;
	  }
	| { readonly state: "expired"; readonly device: DeviceId };

/**
 * What the device's answer to a begin means. The app opens the page the
 * device names for you, so `wrongPage` says why a page isn't the forge's own,
 * or null when it is.
 */
export const codeFrom = (
	result: ActionResult,
	device: DeviceId,
	before: Timestamp | null,
	wrongPage: (url: string) => string | null
): CodeAnswer => {
	const failed = (reason: string): CodeFailed => ({ state: "failed", device, reason });
	if (result.status === "error") return failed(errorText(result.error));
	const code = result.data;
	if (code.status === "refused") return failed(code.reason);
	if (code.status !== "device_code") return failed(t("The device didn't give a code."));
	const wrong = wrongPage(code.verification_uri);
	if (wrong !== null) return failed(wrong);
	return {
		state: "waiting",
		code: {
			device,
			signIn: code.sign_in,
			userCode: code.user_code,
			verificationUri: code.verification_uri,
			expiresAt: code.expires_at,
			before,
		},
	};
};

/** How a waiting code shows at `now`. */
export const codeShown = (
	{ device, userCode, verificationUri, expiresAt }: DeviceCode,
	now: number
): CodeShown =>
	now >= expiresAt
		? { state: "expired", device }
		: { state: "waiting", device, userCode, verificationUri, expiresAt };

/**
 * Asks the device of a waiting code now and then whether the forge refused
 * it, and tells `refused` why. A check that doesn't get through, or a device
 * too old to answer one, says nothing, so the code shows as expired once its
 * time runs out. `check` and `refused` keep their identity from render to
 * render, or each one would start the wait again.
 */
export const useCodeCheck = (
	code: DeviceCode | null,
	check: (device: DeviceId, signIn: SignInId) => Promise<ActionResult>,
	refused: (code: DeviceCode, reason: string) => void
): void => {
	useEffect(() => {
		if (!code) return;
		const timer = setInterval(() => {
			check(code.device, code.signIn).then(
				(result) => {
					if (result.status === "ok" && result.data.status === "refused")
						refused(code, result.data.reason);
				},
				(error: unknown) => console.warn("Couldn't ask about a sign-in", error)
			);
		}, CODE_CHECK_MS);
		return () => clearInterval(timer);
	}, [code, check, refused]);
};
