// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Signing devices in to a GitLab host through your own OAuth
// application's device flow there. Each device signs in by itself with a
// code of its own, so the devices you pick go one after the other: the
// device asks GitLab for a code, you enter it on the host's page, and that
// device is done once its sign-in to the host shows up on the state
// stream, newer than the one it held. Then the next one starts. The Mac and
// the phone both run it from here and only draw it their own way.

import { useEffect, useState } from "react";

import type { DeviceId, ForgeHostSetup, SignInId, Timestamp } from "../bindings";
import type { ActionResult, DataSource } from "../data/source";
import { t } from "../i18n";
import { useNow } from "../lib/clock";
import { errorText } from "../timeline/store";
import { all, type ViewState } from "../view/replica";

/** How often a waiting sign-in asks its device whether GitLab refused it. */
export const GITLAB_CHECK_MS = 2000;

/**
 * When `device` stored its own sign-in to `host`, or null when it holds
 * none. glab's login doesn't count, since it's glab's and not one this
 * flow makes.
 */
export const signedInAt = (view: ViewState, device: DeviceId, host: string): Timestamp | null => {
	const lower = host.toLowerCase();
	return (
		all(view, "credential").find(
			(credential) =>
				credential.device === device &&
				credential.kind.type === "gitlab_user" &&
				credential.kind.host === lower &&
				credential.kind.method !== "glab"
		)?.stored_at ?? null
	);
};

/** Whether the device a code waits on stored a newer sign-in to `host` since. */
const signedInSince = (view: ViewState, code: GitlabCode, host: string): boolean => {
	const at = signedInAt(view, code.device, host);
	return at !== null && at !== code.before;
};

/** A code waiting to be entered on the host. */
export type GitlabCode = {
	readonly device: DeviceId;
	readonly signIn: SignInId;
	readonly userCode: string;
	readonly verificationUri: string;
	readonly expiresAt: Timestamp;
	/** When the device stored the sign-in to the host it held before, if it held one. */
	readonly before: Timestamp | null;
};

/** What a device's answer to a begin comes to: a code to enter, or why not. */
export type GitlabStarted =
	| { readonly state: "waiting"; readonly code: GitlabCode }
	| { readonly state: "failed"; readonly device: DeviceId; readonly reason: string };

/**
 * What the device's answer to a begin means. The app opens the page the
 * device names, so it has to be on the host you're signing in to.
 */
export const gitlabStartedFrom = (
	result: ActionResult,
	device: DeviceId,
	host: string,
	before: Timestamp | null
): GitlabStarted => {
	if (result.status === "error")
		return { state: "failed", device, reason: errorText(result.error) };
	if (result.data.status === "device_code") {
		const code = result.data;
		if (!onHost(code.verification_uri, host)) {
			return {
				state: "failed",
				device,
				reason: t("The device named a page that isn't on {{host}}.", {
					host: host.toLowerCase(),
				}),
			};
		}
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
	}
	const reason =
		result.data.status === "refused" ? result.data.reason : t("The device didn't give a code.");
	return { state: "failed", device, reason };
};

/** An https address's host, with any port after it. */
const HTTPS_HOST = /^https:\/\/([^/:?#@\s]+)(?::\d{1,5})?(?:[/?#]\S*)?$/u;

/** Whether `url` is an https page on `host`. */
const onHost = (url: string, host: string): boolean =>
	HTTPS_HOST.exec(url.trim())?.[1]?.toLowerCase() === host.toLowerCase();

/** Where signing in the devices you picked stands, for the page. */
export type GitlabSignInState =
	| { readonly state: "idle" }
	| { readonly state: "starting"; readonly device: DeviceId }
	/** Waiting for you to enter `userCode` at `verificationUri`. */
	| {
			readonly state: "waiting";
			readonly device: DeviceId;
			readonly userCode: string;
			readonly verificationUri: string;
			readonly expiresAt: Timestamp;
	  }
	/** Every device you picked holds a sign-in now. */
	| { readonly state: "done"; readonly devices: readonly DeviceId[] }
	/** A code ran out with no sign-in. Try again starts that device again. */
	| { readonly state: "expired"; readonly device: DeviceId }
	/** A device wouldn't start one, or GitLab turned it down. */
	| { readonly state: "failed"; readonly device: DeviceId; readonly reason: string };

/** The host, its setup and the devices a run signs in, with how far it got. */
type Run = {
	readonly host: string;
	readonly setup: ForgeHostSetup;
	/** The devices still to sign in, the current one first. */
	readonly left: readonly DeviceId[];
	/** Those signed in so far. */
	readonly done: readonly DeviceId[];
	readonly step:
		| { readonly state: "starting"; readonly device: DeviceId }
		| GitlabStarted
		| { readonly state: "done" };
};

/**
 * Where a run stands at `now`: the current device done once it stored a
 * newer sign-in to the host, its code expired once its time ran out, else
 * as it started.
 */
export const gitlabStateOf = (run: Run | null, view: ViewState, now: number): GitlabSignInState => {
	if (!run) return { state: "idle" };
	const { step } = run;
	if (step.state === "done") return { state: "done", devices: run.done };
	if (step.state !== "waiting") return step;
	const { device, userCode, verificationUri, expiresAt } = step.code;
	if (signedInSince(view, step.code, run.host)) {
		const next = run.left[1];
		return next === undefined
			? { state: "done", devices: [...run.done, device] }
			: { state: "starting", device: next };
	}
	if (now >= expiresAt) return { state: "expired", device };
	return { state: "waiting", device, userCode, verificationUri, expiresAt };
};

/** The calls a GitLab sign-in makes. */
export type GitlabSignInSource = Pick<
	DataSource,
	"beginForgeSignIn" | "checkForgeSignIn" | "cancelForgeSignIn"
>;

/**
 * Signs the devices you pick in to a GitLab host, one after the other.
 * `begin` asks the first for a code; once it holds the sign-in the next
 * starts. While a code waits, its device is asked now and then, so a code
 * GitLab turned down says why. `retry` starts the device that failed or
 * ran out again, and `cancel` stops the run and has the device forget its
 * code.
 */
export const useGitlabSignIn = (source: GitlabSignInSource, view: ViewState) => {
	const [run, setRun] = useState<Run | null>(null);
	const now = useNow(1000);
	const state = gitlabStateOf(run, view, now);

	const start = async (
		host: string,
		setup: ForgeHostSetup,
		left: readonly DeviceId[],
		done: readonly DeviceId[]
	) => {
		const device = left[0];
		if (device === undefined) {
			setRun({ host, setup, left, done, step: { state: "done" } });
			return;
		}
		const before = signedInAt(view, device, host);
		setRun({ host, setup, left, done, step: { state: "starting", device } });
		const result = await source.beginForgeSignIn(device, "gitlab", host, setup);
		const step = gitlabStartedFrom(result, device, host, before);
		setRun((current) =>
			current?.step.state === "starting" && current.step.device === device
				? { ...current, step }
				: current
		);
	};

	// The device that just signed in leaves the run, and the next one starts.
	const signed =
		run?.step.state === "waiting" && signedInSince(view, run.step.code, run.host)
			? run.step.code.signIn
			: null;
	useEffect(() => {
		if (signed === null || !run || run.step.state !== "waiting") return;
		const { host, setup } = run;
		const left = run.left.slice(1);
		const done = [...run.done, run.step.code.device];
		const next = left[0];
		// With none left the run reads as done already, and the next device
		// shows as starting until its code comes.
		if (next === undefined) return;
		const before = signedInAt(view, next, host);
		void source.beginForgeSignIn(next, "gitlab", host, setup).then((result) => {
			const step = gitlabStartedFrom(result, next, host, before);
			setRun((current) =>
				current?.step.state === "waiting" && current.step.code.signIn === signed
					? { host, setup, left, done, step }
					: current
			);
		});
		// It runs once for each code that signed in, with the run of that render.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [signed]);

	// A code that signed in needs no more asking.
	const waitingOn = run?.step.state === "waiting" && signed === null ? run.step.code : null;
	useEffect(() => {
		if (!waitingOn) return;
		const { device, signIn } = waitingOn;
		const timer = setInterval(() => {
			void source.checkForgeSignIn(device, signIn).then((result) => {
				if (result.status !== "ok" || result.data.status !== "refused") return;
				const reason = result.data.reason;
				setRun((current) =>
					current?.step.state === "waiting" && current.step.code.signIn === signIn
						? { ...current, step: { state: "failed", device, reason } }
						: current
				);
			});
		}, GITLAB_CHECK_MS);
		return () => clearInterval(timer);
	}, [source, waitingOn]);

	/** Signs `devices` in to `host` with `setup`, in that order. */
	const begin = (host: string, setup: ForgeHostSetup, devices: readonly DeviceId[]) =>
		start(host.toLowerCase(), setup, devices, []);

	/** Starts the device that failed or ran out again, and the rest after it. */
	const retry = () => (run ? start(run.host, run.setup, run.left, run.done) : Promise.resolve());

	/** Stops the run, and has the device waiting on a code forget it. */
	const cancel = async () => {
		if (run?.step.state === "waiting") {
			await source.cancelForgeSignIn(run.step.code.device, run.step.code.signIn);
		}
		setRun(null);
	};

	return {
		state,
		/** The host the run signs in to, while there's one. */
		host: run?.host ?? null,
		/** The devices after the current one. */
		next: run ? run.left.slice(1) : [],
		begin,
		retry,
		cancel,
	};
};
