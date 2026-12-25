// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Signing devices in to a GitLab host through your own OAuth
// application's device flow there. Each device signs in by itself with a
// code of its own, so the devices you pick go one after the other: the
// device asks GitLab for a code, you enter it on the host's page, and that
// device is done once its sign-in to the host shows up on the state
// stream, newer than the one it held. Then the next one starts. The Mac and
// the phone both run it from here and only draw it their own way.

import { useCallback, useEffect, useRef, useState } from "react";

import type { DeviceId, ForgeHostSetup, Timestamp } from "../bindings";
import type { ActionResult, DataSource } from "../data/source";
import { t } from "../i18n";
import { useNow } from "../lib/clock";
import { all, type ViewState } from "../view/replica";

import {
	CODE_CHECK_MS,
	type CodeAnswer,
	type CodeFailed,
	codeFrom,
	codeShown,
	type CodeShown,
	type DeviceCode,
	useCodeCheck,
} from "./device-code";

/** How often a waiting sign-in asks its device whether GitLab refused it. */
export const GITLAB_CHECK_MS = CODE_CHECK_MS;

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
const signedInSince = (view: ViewState, code: DeviceCode, host: string): boolean => {
	const at = signedInAt(view, code.device, host);
	return at !== null && at !== code.before;
};

/**
 * What the device's answer to a begin means. The page it names has to be on
 * the host you're signing in to.
 */
export const gitlabStartedFrom = (
	result: ActionResult,
	device: DeviceId,
	host: string,
	before: Timestamp | null
): CodeAnswer =>
	codeFrom(result, device, before, (page) =>
		onHost(page, host)
			? null
			: t("The device named a page that isn't on {{host}}.", { host: host.toLowerCase() })
	);

/** An https address's host, with any port after it. */
const HTTPS_HOST = /^https:\/\/([^/:?#@\s]+)(?::\d{1,5})?(?:[/?#]\S*)?$/u;

/** Whether `url` is an https page on `host`. */
const onHost = (url: string, host: string): boolean =>
	HTTPS_HOST.exec(url.trim())?.[1]?.toLowerCase() === host.toLowerCase();

/** Where signing in the devices you picked stands, for the page. */
export type GitlabSignInState =
	| { readonly state: "idle" }
	| { readonly state: "starting"; readonly device: DeviceId }
	| CodeShown
	/** Every device you picked holds a sign-in now. */
	| { readonly state: "done"; readonly devices: readonly DeviceId[] }
	| CodeFailed;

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
		| CodeAnswer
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
	if (signedInSince(view, step.code, run.host)) {
		const next = run.left[1];
		return next === undefined
			? { state: "done", devices: [...run.done, step.code.device] }
			: { state: "starting", device: next };
	}
	return codeShown(step.code, now);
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
	// Each run and each step of one counts up, so an answer that comes back
	// after you canceled or started again changes nothing.
	const asked = useRef(0);
	const now = useNow(1000);
	const state = gitlabStateOf(run, view, now);

	/** Asks `left`'s first device for a code, and keeps what it answers. */
	const ask = async (
		host: string,
		setup: ForgeHostSetup,
		left: readonly DeviceId[],
		done: readonly DeviceId[]
	) => {
		const device = left[0];
		if (device === undefined) return;
		const id = ++asked.current;
		const before = signedInAt(view, device, host);
		const result = await source.beginForgeSignIn(device, "gitlab", host, setup);
		if (asked.current !== id) return;
		const step = gitlabStartedFrom(result, device, host, before);
		setRun({ host, setup, left, done, step });
	};

	/** Starts a run at `left`'s first device. */
	const start = (
		host: string,
		setup: ForgeHostSetup,
		left: readonly DeviceId[],
		done: readonly DeviceId[]
	) => {
		const device = left[0];
		asked.current += 1;
		setRun({
			host,
			setup,
			left,
			done,
			step: device === undefined ? { state: "done" } : { state: "starting", device },
		});
		return ask(host, setup, left, done);
	};

	// Once the device a code waits on signs in, the run reads as the next
	// one starting, and this asks that device for its code.
	const signed =
		run?.step.state === "waiting" && signedInSince(view, run.step.code, run.host)
			? run.step.code.signIn
			: null;
	useEffect(() => {
		if (signed === null || !run || run.step.state !== "waiting") return;
		void ask(run.host, run.setup, run.left.slice(1), [...run.done, run.step.code.device]);
		// It runs once for each code that signed in, with the run of that render.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [signed]);

	const waitingOn =
		state.state === "waiting" && run?.step.state === "waiting" ? run.step.code : null;
	const refused = useCallback(
		({ device, signIn }: DeviceCode, reason: string) =>
			setRun((current) =>
				current?.step.state === "waiting" && current.step.code.signIn === signIn
					? { ...current, step: { state: "failed", device, reason } }
					: current
			),
		[]
	);
	useCodeCheck(waitingOn, source.checkForgeSignIn, refused);

	/** Signs `devices` in to `host` with `setup`, in that order. */
	const begin = (host: string, setup: ForgeHostSetup, devices: readonly DeviceId[]) =>
		start(host.toLowerCase(), setup, devices, []);

	/** Starts the device that failed or ran out again, and the rest after it. */
	const retry = () => (run ? start(run.host, run.setup, run.left, run.done) : Promise.resolve());

	/** Stops the run, and has the device waiting on a code forget it. */
	const cancel = async () => {
		asked.current += 1;
		if (waitingOn) await source.cancelForgeSignIn(waitingOn.device, waitingOn.signIn);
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
