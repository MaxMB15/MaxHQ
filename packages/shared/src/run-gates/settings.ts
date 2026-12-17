// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The settings for runs that wait on your review. maxd acts on them, so
// they live with each device's settings: whether the device watches, how
// often it looks, the repositories it leaves out, whether phones may
// approve there, and how long a run you answered stays on its card after
// it ends. One device watches: the one you pick, which turns it on there
// and off on every other, or with no pick, the one holding your GitHub
// sign-in, and for a GitLab each device signed in to it there in a way
// that may approve. A `maxd` from before RUN_GATES_SINCE keeps none, and
// can't watch; one from before RUN_GATE_ANSWERS_SINCE drops the two about
// answers, since it can't answer; one from before FORGE_GATES_SINCE
// watches no GitLab and drops the three about it: which manual jobs count,
// how old a pipeline may be, and whether an approved deployment starts.

import { formatList, t } from "../i18n";

import {
	type DeviceId,
	type DeviceSettings,
	FINISHED_MINUTES_DEFAULT,
	FINISHED_MINUTES_MAX,
	FORGE_GATES_SINCE,
	type HostWatch,
	type ManualJobs,
	PIPELINE_DAYS_DEFAULT,
	PIPELINE_DAYS_MAX,
	RUN_GATE_DEFAULTS,
	RUN_GATE_EVERY_MAX,
	RUN_GATE_EVERY_MIN,
	RUN_GATES_SINCE,
	type RunGate,
	type RunGateSettings,
	type RunGateWatch,
	type WatchedRepo,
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

/** Whether the maxd on `device` watches GitLab too, and keeps its settings. */
export const takesForgeGates = (view: ViewState, device: DeviceId): boolean =>
	(linkForDevice(view, device)?.protocol ?? 0) >= FORGE_GATES_SINCE;

/** The settings with their defaults filled in. Null `watch` leaves it to the default. */
export type RunGateFields = {
	readonly watch: boolean | null;
	readonly every_seconds: number;
	readonly muted: readonly string[];
	/** Whether a phone the Mac lets do everything may approve here. */
	readonly phones_approve: boolean;
	/** Minutes a run you answered stays on its card after it ends; 0 takes it off as it ends. */
	readonly finished_minutes: number;
	/** Which of a GitLab pipeline's manual jobs wait on you. */
	readonly manual_jobs: ManualJobs;
	/** Days a GitLab pipeline's gates count for; 0 at any age. */
	readonly pipeline_days: number;
	/** Whether approving a GitLab deployment starts its job once GitLab has every approval. */
	readonly start_approved: boolean;
};

/**
 * The defaults, as maxd has them: no pick, a look every minute, nothing
 * muted, phones may approve, an answered run's card stays an hour after
 * the run ends, and on GitLab the manual jobs a pipeline waits on count,
 * for a week, and an approved deployment starts.
 */
export const DEFAULT_RUN_GATE_SETTINGS: RunGateFields = {
	watch: null,
	every_seconds: RUN_GATE_DEFAULTS.every_seconds,
	muted: [],
	phones_approve: true,
	finished_minutes: FINISHED_MINUTES_DEFAULT,
	manual_jobs: "blocking",
	pipeline_days: PIPELINE_DAYS_DEFAULT,
	start_approved: true,
};

/** A manual jobs choice as a device sent it, the default for one this build doesn't know. */
const manualJobsOf = (kept: unknown): ManualJobs =>
	kept === "all" || kept === "off" || kept === "blocking" ? kept : "blocking";

/** Settings as a device sent them, with the defaults for what's missing. */
export const filledRunGateSettings = (kept: RunGateSettings | null | undefined): RunGateFields => ({
	watch: kept?.watch ?? null,
	every_seconds: kept?.every_seconds ?? DEFAULT_RUN_GATE_SETTINGS.every_seconds,
	muted: [...(kept?.muted ?? [])],
	phones_approve: kept?.phones_approve ?? DEFAULT_RUN_GATE_SETTINGS.phones_approve,
	finished_minutes: kept?.finished_minutes ?? DEFAULT_RUN_GATE_SETTINGS.finished_minutes,
	manual_jobs: manualJobsOf(kept?.manual_jobs),
	pipeline_days: kept?.pipeline_days ?? DEFAULT_RUN_GATE_SETTINGS.pipeline_days,
	start_approved: kept?.start_approved ?? DEFAULT_RUN_GATE_SETTINGS.start_approved,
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
	a.manual_jobs === b.manual_jobs &&
	a.pipeline_days === b.pipeline_days &&
	a.start_approved === b.start_approved &&
	a.muted.length === b.muted.length &&
	a.muted.every((repo) => b.muted.includes(repo));

/** The settings as the wire takes them. */
export const runGateWire = (fields: RunGateFields): RunGateSettings => ({
	...(fields.watch === null ? {} : { watch: fields.watch }),
	every_seconds: fields.every_seconds,
	muted: [...fields.muted],
	phones_approve: fields.phones_approve,
	finished_minutes: fields.finished_minutes,
	manual_jobs: fields.manual_jobs,
	pipeline_days: fields.pipeline_days,
	start_approved: fields.start_approved,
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

/** How old a GitLab pipeline may be, as Settings offers it, in days. 0 is "Never". */
export const PIPELINE_DAY_PRESETS = [1, 3, 7, 30, 0] as const;

/** A pipeline's age limit in words, such as "7 days" or "Never". */
export const pipelineDaysText = (days: number): string =>
	days === 0 ? t("Never") : t("{{count, number}} day", { count: days });

/** The age limits to pick from, with one set elsewhere among them, Never last. */
export const pipelineDayOptions = (current: number): Option[] => {
	const offered: number[] = PIPELINE_DAY_PRESETS.includes(
		current as (typeof PIPELINE_DAY_PRESETS)[number]
	)
		? [...PIPELINE_DAY_PRESETS]
		: [...PIPELINE_DAY_PRESETS, current];
	return offered
		.sort((a, b) => (a === 0 ? 1 : b === 0 ? -1 : a - b))
		.map((days) => ({ value: String(days), label: pipelineDaysText(days) }));
};

/** An age limit brought into the range maxd keeps, in whole days. */
export const pipelineDaysInRange = (days: number): number =>
	Math.min(PIPELINE_DAYS_MAX, Math.max(0, Math.round(days)));

/** The manual jobs choices, as Settings offers them. */
export const manualJobOptions = (): Option[] => [
	{
		value: "blocking",
		label: t("Those the pipeline waits on"),
		detail: t("Manual jobs that may not fail, which GitLab calls blocking"),
	},
	{
		value: "all",
		label: t("Every manual job"),
		detail: t("Optional ones too, such as a deploy a passed pipeline leaves for you"),
	},
	{
		value: "off",
		label: t("None"),
		detail: t("Only deployments held for approval"),
	},
];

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

/**
 * Whether the device that published `gate` holds a sign-in that answers
 * it as you: your GitHub sign-in, or on GitLab one to the gate's host that
 * doesn't only read.
 */
export const holdsSignInFor = (view: ViewState, gate: RunGate): boolean => {
	if (gate.forge !== "gitlab") return holdsGithubSignIn(view, gate.device);
	return all(view, "credential").some(
		(credential) =>
			credential.device === gate.device &&
			credential.kind.type === "gitlab_user" &&
			credential.kind.host.toLowerCase() === gate.host.toLowerCase() &&
			!credential.kind.read_only
	);
};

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

/** One GitLab a device watches, or would: the host and how its watch stands. */
export type HostRow = { readonly device: DeviceId; readonly host: HostWatch };

/** Each GitLab host every device is signed in to, by host, then device. */
export const hostWatches = (view: ViewState): HostRow[] =>
	runGateWatches(view)
		.flatMap((watch) => (watch.hosts ?? []).map((host) => ({ device: watch.device, host })))
		.sort((a, b) => a.host.host.localeCompare(b.host.host));

/** The GitLab hosts more than one device watches, so each pushes the same runs. */
export const hostsWatchedTwice = (view: ViewState): string[] => {
	const counts = new Map<string, number>();
	for (const row of hostWatches(view))
		if (row.host.state === "watching")
			counts.set(row.host.host, (counts.get(row.host.host) ?? 0) + 1);
	return [...counts].filter(([, count]) => count > 1).map(([host]) => host);
};

/** The devices that watch a GitLab, whose settings for GitLab Settings sets. */
export const gitlabWatchers = (view: ViewState): DeviceId[] => [
	...new Set(
		hostWatches(view)
			.filter((row) => row.host.state === "watching")
			.map((row) => row.device)
	),
];

/**
 * The devices GitLab's settings go to: each that watches a GitLab and
 * keeps them, else `fallback`, the device the rest of the settings go to,
 * where it keeps them.
 */
export const gitlabTargets = (view: ViewState, fallback: DeviceId | null): DeviceId[] => {
	const watching = gitlabWatchers(view).filter((device) => takesForgeGates(view, device));
	if (watching.length > 0) return watching;
	return fallback !== null && takesForgeGates(view, fallback) ? [fallback] : [];
};

/** `fields` with GitLab's three at their defaults, the rest kept. */
export const withGitlabDefaults = (fields: RunGateFields): RunGateFields => ({
	...fields,
	manual_jobs: DEFAULT_RUN_GATE_SETTINGS.manual_jobs,
	pipeline_days: DEFAULT_RUN_GATE_SETTINGS.pipeline_days,
	start_approved: DEFAULT_RUN_GATE_SETTINGS.start_approved,
});

/** Whether GitLab's three settings are at their defaults. */
export const gitlabAtDefaults = (fields: RunGateFields): boolean =>
	fields.manual_jobs === DEFAULT_RUN_GATE_SETTINGS.manual_jobs &&
	fields.pipeline_days === DEFAULT_RUN_GATE_SETTINGS.pipeline_days &&
	fields.start_approved === DEFAULT_RUN_GATE_SETTINGS.start_approved;

/** A repository a device watches, with the device, so a mute goes to it. */
export type RepoRow = { readonly device: DeviceId; readonly repo: WatchedRepo };

/**
 * Every repository the devices watch, once each, a watching device's
 * first. Only a device that watches lists any, so GitHub's come from the
 * one that watches GitHub and each GitLab's from the ones watching it.
 */
export const watchedRepoRows = (view: ViewState): RepoRow[] => {
	const seen = new Set<string>();
	const rows: RepoRow[] = [];
	const watches = runGateWatches(view).sort(
		(a, b) => Number(b.state === "watching") - Number(a.state === "watching")
	);
	for (const watch of watches)
		for (const repo of watch.repos) {
			const key = mutedKey(repo.host, repo.repo);
			if (seen.has(key)) continue;
			seen.add(key);
			rows.push({ device: watch.device, repo });
		}
	return rows;
};

/** How a device's watch on one GitLab stands, in words. */
export const hostWatchText = (view: ViewState, row: HostRow): string => {
	const device = deviceName(view, row.device);
	const login = row.host.login ?? "";
	if (row.host.state === "watching")
		return row.host.read_only
			? t(
					"Watched on {{device}} as {{login}}, with a sign-in that only reads, so its runs open on GitLab",
					{ device, login }
				)
			: t("Watched on {{device}} as {{login}}", { device, login });
	return row.host.read_only
		? t(
				"Not watched on {{device}}: its sign-in only reads, so it watches only once you pick it",
				{ device }
			)
		: t("Not watched on {{device}}", { device });
};

/** What a watched repository's row says it watches. */
export const watchedRepoText = (repo: WatchedRepo): string => {
	const environments = repo.environments.join(", ");
	if (repo.forge !== "gitlab") return t("Environments: {{environments}}", { environments });
	if (repo.manual_jobs)
		return environments
			? t("Environments: {{environments}}, and manual jobs", { environments })
			: t("Deployments held for approval, and manual jobs");
	return environments
		? t("Environments: {{environments}}", { environments })
		: t("Deployments held for approval");
};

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
			"Runs that wait for your review on GitHub or GitLab, such as a release at its signing step."
		);
	},
	get device() {
		return t("Watching device");
	},
	get deviceHint() {
		return t(
			"The device that checks GitHub and GitLab and pushes to your phones. Pick one that stays on and holds your sign-ins."
		);
	},
	get auto() {
		return t("Automatic");
	},
	get autoHint() {
		return t("The device that holds your GitHub sign-in");
	},
	get autoGitlabHint() {
		return t("For a GitLab, each device signed in to it in a way that may approve watches it.");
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
	get gitlab() {
		return t("GitLab");
	},
	get gitlabHint() {
		return t(
			"Deployments held for approval at a protected environment, and manual jobs a pipeline waits on, in the GitLab projects you may run jobs in. GitLab counts every check against its rate limit."
		);
	},
	get hosts() {
		return t("Hosts");
	},
	get noHosts() {
		return t(
			"No device is signed in to a GitLab yet. Sign in under Settings, GitLab, to watch its deployments and manual jobs."
		);
	},
	get manualJobs() {
		return t("Manual jobs");
	},
	get manualJobsHint() {
		return t(
			"Which manual jobs wait on you. Run starts one; Leave keeps it waiting on GitLab, since GitLab can't turn one down."
		);
	},
	get pipelineDays() {
		return t("Leave out pipelines older than");
	},
	get pipelineDaysHint() {
		return t(
			"A GitLab pipeline can wait for weeks. Older ones, and those a newer pipeline of their branch or tag replaced, don't show."
		);
	},
	get startApproved() {
		return t("Start a deployment once approved");
	},
	get startApprovedHint() {
		return t(
			"GitLab leaves an approved deployment's job waiting for someone to run it. With this on, MaxHQ runs it as you once GitLab has every approval it needs."
		);
	},
};

/** The warning that more than one device watches each of `hosts`. */
export const hostsTwiceText = (hosts: readonly string[]): string =>
	t(
		"More than one device watches {{hosts}}, so each pushes the same runs. Pick one device to watch, or sign out of it on the others.",
		{ hosts: formatList(hosts) }
	);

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
