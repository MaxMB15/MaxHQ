// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The settings for runs that wait on your review. maxd acts on them, so
// they live with each device's settings: whether the device watches, how
// often it looks, the repositories it leaves out, whether phones may
// approve there, and how long a run you answered stays on its card after
// it ends. One device watches: the one you pick, which turns it on there
// and off on every other, or with no pick, the one holding your GitHub
// sign-in. A `maxd` from before RUN_GATES_SINCE keeps none, and can't
// watch; one from before RUN_GATE_ANSWERS_SINCE drops the two about
// answers, since it can't answer.

import { t } from "../i18n";

import {
	type DeviceId,
	type DeviceSettings,
	FINISHED_MINUTES_DEFAULT,
	FINISHED_MINUTES_MAX,
	RUN_GATE_DEFAULTS,
	RUN_GATE_EVERY_MAX,
	RUN_GATE_EVERY_MIN,
	RUN_GATES_SINCE,
	type RunGateSettings,
	type RunGateWatch,
	type WatchState,
} from "../bindings";
import type { Option } from "../new-agent/spec";
import { minutesText } from "../settings/minutes";
import { all, type ViewState } from "../view/replica";
import { deviceName, linkForDevice } from "../view/select";

/** Whether the maxd on `device` watches for runs that wait, and keeps these settings. */
export const takesRunGates = (view: ViewState, device: DeviceId): boolean => {
	const protocol = linkForDevice(view, device)?.protocol ?? null;
	return protocol !== null && protocol >= RUN_GATES_SINCE;
};

/** The settings with their defaults filled in. Null `watch` leaves it to the default. */
export type RunGateFields = {
	readonly watch: boolean | null;
	readonly every_seconds: number;
	readonly muted: readonly string[];
	/** Whether a phone the Mac lets do everything may approve here. */
	readonly phones_approve: boolean;
	/** Minutes a run you answered stays on its card after it ends; 0 takes it off as it ends. */
	readonly finished_minutes: number;
};

/**
 * The defaults, as maxd has them: no pick, a look every minute, nothing
 * muted, phones may approve, and an answered run's card stays an hour
 * after the run ends.
 */
export const DEFAULT_RUN_GATE_SETTINGS: RunGateFields = {
	watch: null,
	every_seconds: RUN_GATE_DEFAULTS.every_seconds,
	muted: [],
	phones_approve: true,
	finished_minutes: FINISHED_MINUTES_DEFAULT,
};

/** Settings as a device sent them, with the defaults for what's missing. */
export const filledRunGateSettings = (kept: RunGateSettings | null | undefined): RunGateFields => ({
	watch: kept?.watch ?? null,
	every_seconds: kept?.every_seconds ?? DEFAULT_RUN_GATE_SETTINGS.every_seconds,
	muted: [...(kept?.muted ?? [])],
	phones_approve: kept?.phones_approve ?? DEFAULT_RUN_GATE_SETTINGS.phones_approve,
	finished_minutes: kept?.finished_minutes ?? DEFAULT_RUN_GATE_SETTINGS.finished_minutes,
});

/** A device's settings for runs that wait, with the defaults for any it leaves out. */
export const runGateSettingsOf = (view: ViewState, device: DeviceId): RunGateFields =>
	filledRunGateSettings(view.tables.device_settings.get(device)?.run_gates);

/** Whether two sets say the same, the muted repositories in any order. */
export const sameRunGateSettings = (a: RunGateFields, b: RunGateFields): boolean =>
	a.watch === b.watch &&
	a.every_seconds === b.every_seconds &&
	a.phones_approve === b.phones_approve &&
	a.finished_minutes === b.finished_minutes &&
	a.muted.length === b.muted.length &&
	a.muted.every((repo) => b.muted.includes(repo));

/** The settings as the wire takes them. */
export const runGateWire = (fields: RunGateFields): RunGateSettings => ({
	...(fields.watch === null ? {} : { watch: fields.watch }),
	every_seconds: fields.every_seconds,
	muted: [...fields.muted],
	phones_approve: fields.phones_approve,
	finished_minutes: fields.finished_minutes,
});

/** How a muted repository is kept, as maxd matches it: its host and path in lower case. */
export const mutedKey = (host: string, repo: string): string => `${host}/${repo}`.toLowerCase();

/** The settings with `host`/`repo` muted or not. */
export const withMuted = (
	fields: RunGateFields,
	host: string,
	repo: string,
	muted: boolean
): RunGateFields => {
	const key = mutedKey(host, repo);
	const rest = fields.muted.filter((each) => each !== key);
	return { ...fields, muted: muted ? [...rest, key].sort() : rest };
};

/** The times between looks Settings offers, in seconds. */
export const EVERY_PRESETS = [30, 60, 120, 300, 900] as const;

/** A time between looks in words, such as "30 seconds" or "5 minutes". */
export const everyText = (seconds: number): string =>
	seconds % 60 === 0
		? minutesText(seconds / 60)
		: t("{{count, number}} second", { count: seconds });

/** The times between looks to pick from, with one set elsewhere among them. */
export const everyOptions = (current: number): Option[] =>
	(EVERY_PRESETS.includes(current as (typeof EVERY_PRESETS)[number])
		? [...EVERY_PRESETS]
		: [...EVERY_PRESETS, current]
	)
		.sort((a, b) => a - b)
		.map((seconds) => ({ value: String(seconds), label: everyText(seconds) }));

/** A time between looks brought into the range maxd keeps, in whole seconds. */
export const everyInRange = (seconds: number): number =>
	Math.min(RUN_GATE_EVERY_MAX, Math.max(RUN_GATE_EVERY_MIN, Math.round(seconds)));

/** How long a finished run's card stays, as Settings offers it, in minutes. 0 is "As it ends". */
export const FINISHED_PRESETS = [0, 15, 60, 240, 1440] as const;

/** How long a finished run's card stays, in words, such as "1 hour" or "As it ends". */
export const finishedText = (minutes: number): string =>
	minutes === 0 ? t("As it ends") : minutesText(minutes);

/** The times a finished run's card stays to pick from, with one set elsewhere among them. */
export const finishedOptions = (current: number): Option[] =>
	(FINISHED_PRESETS.includes(current as (typeof FINISHED_PRESETS)[number])
		? [...FINISHED_PRESETS]
		: [...FINISHED_PRESETS, current]
	)
		.sort((a, b) => a - b)
		.map((minutes) => ({ value: String(minutes), label: finishedText(minutes) }));

/** A finished run's time on its card brought into the range maxd keeps, in whole minutes. */
export const finishedInRange = (minutes: number): number =>
	Math.min(FINISHED_MINUTES_MAX, Math.max(0, Math.round(minutes)));

/** The devices that can watch, by name. */
export const watchDevices = (view: ViewState): DeviceId[] =>
	all(view, "device")
		.map((device) => device.id)
		.filter((device) => takesRunGates(view, device))
		.sort((a, b) => deviceName(view, a).localeCompare(deviceName(view, b)));

/** Whether `device` holds your GitHub sign-in. */
export const holdsGithubSignIn = (view: ViewState, device: DeviceId): boolean =>
	all(view, "credential").some(
		(credential) => credential.device === device && credential.kind.type === "github_user"
	);

/** The device you picked to watch, or "auto" for none picked. */
export type WatchPick = DeviceId | "auto";

/** The pick as the devices' settings have it: the one set to watch, else automatic. */
export const watchPick = (view: ViewState): WatchPick =>
	watchDevices(view).find((device) => runGateSettingsOf(view, device).watch === true) ?? "auto";

/**
 * The settings each device that can watch takes for `pick`: on for the
 * device picked and off for every other, or the default everywhere for
 * automatic. Only those that change are given.
 */
export const watchChanges = (
	view: ViewState,
	pick: WatchPick
): { readonly device: DeviceId; readonly fields: RunGateFields }[] =>
	watchDevices(view).flatMap((device) => {
		const fields = runGateSettingsOf(view, device);
		const watch = pick === "auto" ? null : device === pick;
		return fields.watch === watch ? [] : [{ device, fields: { ...fields, watch } }];
	});

/** The settings to save on `device` with `fields` for its runs that wait. */
export const withRunGates = (
	settings: Omit<DeviceSettings, "run_gates">,
	fields: RunGateFields
): DeviceSettings => ({ ...settings, run_gates: runGateWire(fields) });

/** Each device's watch, as it published it, by name. */
export const runGateWatches = (view: ViewState): RunGateWatch[] =>
	all(view, "run_gate_watch").sort((a, b) =>
		deviceName(view, a.device).localeCompare(deviceName(view, b.device))
	);

/** The devices that watch now. More than one means each pushes the same runs. */
export const watchingDevices = (view: ViewState): DeviceId[] =>
	runGateWatches(view)
		.filter((watch) => watch.state === "watching")
		.map((watch) => watch.device);

/** How a device's watch stands, in words. */
export const watchStateText = (state: WatchState): string => {
	switch (state) {
		case "watching":
			return t("Watching");
		case "off":
			return t("Not watching");
		case "no_sign_in":
			return t("Sign in to GitHub on this device to watch");
		case "no_app":
			return t("Send this device the GitHub App to watch");
		case "no_actions":
			return t("The GitHub App can't read Actions yet");
		default:
			return t("Update MaxHQ to see how this device watches");
	}
};

/** The labels and one-line hints of the Approvals settings, in the interface's language. */
export const RUN_GATE_SETTING_WORDS = {
	get group() {
		return t("Approvals");
	},
	get groupHint() {
		return t(
			"Runs that wait for your review on GitHub, such as a release at its signing step."
		);
	},
	get device() {
		return t("Watching device");
	},
	get deviceHint() {
		return t(
			"The device that checks GitHub and pushes to your phones. Pick one that stays on and holds your GitHub sign-in."
		);
	},
	get auto() {
		return t("Automatic");
	},
	get autoHint() {
		return t("The device that holds your GitHub sign-in");
	},
	get every() {
		return t("Check every");
	},
	get everyHint() {
		return t("A check that finds nothing new doesn't count against GitHub's rate limit.");
	},
	get repos() {
		return t("Repositories");
	},
	get reposHint() {
		return t(
			"Those with an environment that names you as a reviewer. Mute one to stop its cards and pushes."
		);
	},
	get mute() {
		return t("Mute");
	},
	get muted() {
		return t("Muted");
	},
	get noRepos() {
		return t("No repository the App reaches has an environment that names you yet.");
	},
	get several() {
		return t("More than one device watches, so each pushes the same runs. Pick one to watch.");
	},
	get reset() {
		return t("Reset to default");
	},
	get custom() {
		return t("Custom…");
	},
	get answering() {
		return t("Approve and Reject");
	},
	get answeringHint() {
		return t(
			"MaxHQ approves and rejects as you, with the GitHub sign-in on the watching device."
		);
	},
	get confirm() {
		return t("Confirm before answering");
	},
	get confirmHint() {
		return t(
			"Approve and Reject open a second step on the card that names the environment and the jobs, with room for a comment."
		);
	},
	get phones() {
		return t("Phones may approve");
	},
	get phonesHint() {
		return t(
			"Only phones you let do everything on the watching device, under Phones. Any paired phone may reject."
		);
	},
	get finished() {
		return t("Keep a finished run's card");
	},
	get finishedHint() {
		return t(
			"After you answer, the card follows the run. This is how long it stays once the run ends."
		);
	},
};

/**
 * What the App lacks for the watch and how to add it, when it lacks
 * something: Actions: Read on the App, or the request accepted where it's
 * installed. Null when nothing's missing.
 */
export const missingAccessText = (watch: RunGateWatch | undefined): string | null => {
	if (watch?.state === "no_actions")
		return t(
			'The GitHub App needs Actions: Read to see runs that wait for you. On the App\'s GitHub page, open Permissions & events, set Actions to "Read-only" and save. Then accept the change under Settings, Applications, Installed GitHub Apps, Configure.'
		);
	if (watch && watch.not_granted.length > 0)
		return t(
			"{{accounts}} hasn't accepted Actions: Read for the GitHub App yet, so its repositories go unwatched. On GitHub, open Settings, Applications, Installed GitHub Apps, click Configure next to the App, and accept the request.",
			{ accounts: watch.not_granted.join(", "), count: watch.not_granted.length }
		);
	return null;
};
