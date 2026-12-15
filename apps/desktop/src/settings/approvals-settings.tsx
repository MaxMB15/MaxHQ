// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The Approvals card in Notifications: runs that wait for your review on
// GitHub. One device watches for them, so the card starts with which: the
// one you pick, which turns the watch on there and off on every other, or
// Automatic, the device holding your GitHub sign-in. What the GitHub App
// lacks for it shows here with where to add it. How often it checks and
// the repositories it mutes are that device's, since its maxd acts on
// them while the app is closed. So are whether phones may approve there and
// how long a run you answered stays on its card after it ends; whether
// Approve and Reject ask first is this Mac's. Reset to default puts the
// check back to a minute, unmutes everything, goes back to Automatic, lets
// phones approve, keeps a finished run's card an hour and asks first.

import { ExternalLink } from "lucide-react";
import { type ReactNode, useState } from "react";

import { DEFAULT_APPROVAL_PREFS, setApprovalPrefs, useApprovalPrefs } from "@/app/approval-prefs";
import { useServices, useViewOf } from "@/app/services";
import { Switch } from "@/components/ui/switch";
import { Picker } from "@/new-agent/picker";
import type { DeviceId, RunGateWatch } from "@maxhq/shared/bindings";
import {
	FINISHED_MINUTES_MAX,
	RUN_GATE_EVERY_MAX,
	RUN_GATE_EVERY_MIN,
} from "@maxhq/shared/bindings";
import { formatList, t as translate, useI18n } from "@maxhq/shared/i18n";
import type { Option } from "@maxhq/shared/new-agent/spec";
import {
	DEFAULT_RUN_GATE_SETTINGS,
	everyInRange,
	everyOptions,
	finishedInRange,
	finishedOptions,
	holdsGithubSignIn,
	missingAccessText,
	mutedKey,
	RUN_GATE_SETTING_WORDS,
	type RunGateFields,
	runGateSettingsOf,
	runGateWatches,
	runGateWire,
	sameRunGateSettings,
	takesRunGates,
	type WatchPick,
	watchChanges,
	watchDevices,
	watchingDevices,
	watchPick,
	watchStateText,
	withMuted,
} from "@maxhq/shared/run-gates/settings";
import { deviceSettingsOf } from "@maxhq/shared/settings/device-settings";
import { all, type EntityKind, type ViewState } from "@maxhq/shared/view/replica";
import { deviceName, linkForDevice } from "@maxhq/shared/view/select";

import { Part, Row, Section } from "./controls";
import { minutes, PresetPick, ResetRow, seconds } from "./prompts-settings";
import { failureOf, type Note } from "./result";

/** The card's headings and labels, as their keys, for the settings search and the guide. */
export const APPROVALS_TERMS: readonly string[] = [
	"Approvals",
	"Watching device",
	"Automatic",
	"Check every",
	"Repositories",
	"Mute",
	"Approve and Reject",
	"Confirm before answering",
	"Phones may approve",
	"Keep a finished run's card",
	"Custom…",
	"Reset to default",
];

// What the card reads from the view: the devices, how they're reached,
// their settings, how each one's watch stands and who holds a sign-in.
const KINDS: readonly EntityKind[] = [
	"device",
	"device_link",
	"device_settings",
	"run_gate_watch",
	"credential",
];

/** The value of Automatic in the picker, which no device ID takes. */
const AUTO = "auto";

/** Where you accept a permission an App added, for the installations that haven't yet. */
const INSTALLATIONS_URL = "https://github.com/settings/installations";

/** Where you change what a GitHub App you made asks for. */
const APPS_URL = "https://github.com/settings/apps";

/** A device's watch, as it published it. */
const watchOf = (view: ViewState, device: DeviceId | null): RunGateWatch | undefined =>
	device === null ? undefined : view.tables.run_gate_watch.get(device);

/**
 * A device that would watch but lacks something, such as the App's
 * Actions: Read or your sign-in. Its maxd says so only while its settings
 * have it watch, so it's the one the card is about.
 */
const wantingWatch = (view: ViewState): RunGateWatch | undefined =>
	runGateWatches(view).find((each) => each.state !== "watching" && each.state !== "off");

/**
 * The device the rest of the card sets: the one that watches, else the one
 * you picked, else one that would watch, else the one holding your GitHub
 * sign-in. Null when there's none, so nothing can be set yet.
 */
const settingDevice = (view: ViewState, pick: WatchPick): DeviceId | null =>
	watchingDevices(view)[0] ??
	(pick === AUTO ? undefined : pick) ??
	wantingWatch(view)?.device ??
	watchDevices(view).find((device) => holdsGithubSignIn(view, device)) ??
	null;

/** The devices whose maxd is too old to watch, by name. */
const tooOld = (view: ViewState): string[] =>
	all(view, "device")
		.filter((device) => {
			const protocol = linkForDevice(view, device.id)?.protocol ?? null;
			return protocol !== null && !takesRunGates(view, device.id);
		})
		.map((device) => deviceName(view, device.id))
		.sort((a, b) => a.localeCompare(b));

/** Saves settings on one device after another, and says how it went. */
const useSaves = (view: ViewState) => {
	const { source } = useServices();
	const [note, setNote] = useState<Note | null>(null);
	const save = async (each: readonly { device: DeviceId; fields: RunGateFields }[]) => {
		if (each.length === 0) return;
		setNote({ text: translate("Saving"), error: false });
		for (const { device, fields } of each) {
			try {
				const failure = failureOf(
					await source.setDeviceSettings({
						device,
						...deviceSettingsOf(view, device),
						run_gates: runGateWire(fields),
					})
				);
				if (failure) {
					setNote({ text: failure, error: true });
					return;
				}
			} catch (error) {
				console.warn(translate("Couldn't save the device settings"), error);
				setNote({ text: translate("Couldn't save it. Try again."), error: true });
				return;
			}
		}
		setNote({ text: translate("Saved"), error: false });
	};
	return { save, note };
};

/** A line under a part, plain or as a warning. */
const Line = ({ children, warn = false }: { children: ReactNode; warn?: boolean }) => (
	<p
		className={
			warn
				? "border-t border-sidebar-border px-4 py-2.5 text-[12px] text-status-connecting-text"
				: "border-t border-sidebar-border px-4 py-2.5 text-[12px] text-muted-foreground"
		}
	>
		{children}
	</p>
);

/** The Approvals card. */
export const ApprovalsSettings = () => {
	useI18n();
	const W = RUN_GATE_SETTING_WORDS;
	const view = useViewOf(KINDS);
	const { save, note } = useSaves(view);
	const devices = watchDevices(view);
	const pick = watchPick(view);
	const watching = watchingDevices(view);
	const target = settingDevice(view, pick);
	const fields = target === null ? DEFAULT_RUN_GATE_SETTINGS : runGateSettingsOf(view, target);
	const watch = watchOf(view, target);
	const holder = devices.find((device) => holdsGithubSignIn(view, device));
	const watches = new Map(runGateWatches(view).map((each) => [each.device, each]));
	const old = tooOld(view);
	const missing = missingAccessText(watch);
	const prefs = useApprovalPrefs();

	const options: Option[] = [
		{
			value: AUTO,
			label: W.auto,
			detail: holder
				? translate("{{hint}}: {{device}}", {
						hint: W.autoHint,
						device: deviceName(view, holder),
					})
				: W.autoHint,
		},
		...devices.map((device) => {
			const state = watches.get(device)?.state;
			return {
				value: device,
				label: deviceName(view, device),
				...(state ? { detail: watchStateText(state) } : {}),
			};
		}),
	];

	const onTarget = (change: (fields: RunGateFields) => RunGateFields) => {
		if (target === null) return;
		const next = change(fields);
		if (!sameRunGateSettings(next, fields)) void save([{ device: target, fields: next }]);
	};

	const reset = () => {
		setApprovalPrefs(DEFAULT_APPROVAL_PREFS);
		const changes = watchChanges(view, AUTO).filter((each) => each.device !== target);
		const home =
			target === null
				? []
				: [{ device: target, fields: { ...DEFAULT_RUN_GATE_SETTINGS, watch: null } }];
		void save([...home, ...changes]);
	};
	const isDefault =
		pick === AUTO &&
		prefs.confirm === DEFAULT_APPROVAL_PREFS.confirm &&
		(target === null ||
			sameRunGateSettings(fields, { ...DEFAULT_RUN_GATE_SETTINGS, watch: fields.watch }));

	return (
		<Section title={W.group} hint={translate("Kept by each device's maxd")}>
			<p className="px-4 pb-2 text-[12px] text-muted-foreground">{W.groupHint}</p>
			<Part title={W.device}>
				<Row title={W.device} sub={W.deviceHint}>
					<Picker
						label={W.device}
						value={pick}
						options={options}
						onChange={(value) =>
							void save(watchChanges(view, value === AUTO ? AUTO : value))
						}
						disabled={devices.length === 0}
					/>
				</Row>
				{devices.length === 0 ? (
					<Line>{translate("Connect a device to change these.")}</Line>
				) : null}
				{watching.length > 1 ? <Line warn>{W.several}</Line> : null}
				{old.length > 0 ? (
					<Line>
						{translate("Update maxd on {{devices}} to let it watch.", {
							devices: formatList(old),
						})}
					</Line>
				) : null}
				{missing ? (
					<Line warn>
						{missing}{" "}
						<a
							href={watch?.state === "no_actions" ? APPS_URL : INSTALLATIONS_URL}
							target="_blank"
							rel="noreferrer"
							className="inline-flex items-center gap-1 text-primary hover:underline"
						>
							{watch?.state === "no_actions"
								? translate("Open your GitHub Apps")
								: translate("Open installed GitHub Apps")}
							<ExternalLink aria-hidden size={11} strokeWidth={2} />
						</a>
					</Line>
				) : null}
				{watch?.problem ? (
					<Line warn>
						{translate("GitHub said: {{problem}}", { problem: watch.problem })}
					</Line>
				) : null}
			</Part>
			<Part title={W.every}>
				<Row title={W.every} sub={W.everyHint}>
					<PresetPick
						label={W.every}
						value={fields.every_seconds}
						options={everyOptions(fields.every_seconds)}
						custom={seconds(RUN_GATE_EVERY_MIN, RUN_GATE_EVERY_MAX)}
						onPick={(every) =>
							onTarget((kept) => ({ ...kept, every_seconds: everyInRange(every) }))
						}
						disabled={target === null}
					/>
				</Row>
				{target === null ? (
					<Line>
						{translate(
							"No device watches yet, so there's nothing to set this on. Sign in to GitHub on a device, or pick one above."
						)}
					</Line>
				) : null}
			</Part>
			<Part title={W.repos} hint={target === null ? undefined : deviceName(view, target)}>
				<p className="px-4 pb-2 text-[12px] text-muted-foreground">{W.reposHint}</p>
				{watch && watch.repos.length > 0 ? (
					watch.repos.map((repo) => {
						// The device's settings say it at once; the watch's own
						// mark follows at its next look.
						const muted = fields.muted.includes(mutedKey(repo.host, repo.repo));
						return (
							<Row
								key={`${repo.host}/${repo.repo}`}
								title={repo.repo}
								sub={translate("Environments: {{environments}}", {
									environments: repo.environments.join(", "),
								})}
							>
								{muted ? (
									<span className="text-[11.5px] text-muted-foreground">
										{W.muted}
									</span>
								) : null}
								<Switch
									aria-label={translate("Mute {{repo}}", { repo: repo.repo })}
									checked={muted}
									disabled={target === null}
									onCheckedChange={(on) =>
										onTarget((kept) =>
											withMuted(kept, repo.host, repo.repo, on)
										)
									}
								/>
							</Row>
						);
					})
				) : (
					<Line>{W.noRepos}</Line>
				)}
			</Part>
			<Part title={W.answering}>
				<p className="px-4 pb-2 text-[12px] text-muted-foreground">{W.answeringHint}</p>
				<Row title={W.confirm} sub={W.confirmHint}>
					<Switch
						aria-label={W.confirm}
						checked={prefs.confirm}
						onCheckedChange={(confirm) => setApprovalPrefs({ ...prefs, confirm })}
					/>
				</Row>
				<Row
					title={W.phones}
					sub={
						target === null
							? W.phonesHint
							: translate("{{hint}} On {{device}}.", {
									hint: W.phonesHint,
									device: deviceName(view, target),
								})
					}
				>
					<Switch
						aria-label={W.phones}
						checked={fields.phones_approve}
						disabled={target === null}
						onCheckedChange={(on) =>
							onTarget((kept) => ({ ...kept, phones_approve: on }))
						}
					/>
				</Row>
				<Row title={W.finished} sub={W.finishedHint}>
					<PresetPick
						label={W.finished}
						value={fields.finished_minutes}
						options={finishedOptions(fields.finished_minutes)}
						custom={minutes(0, FINISHED_MINUTES_MAX)}
						onPick={(kept) =>
							onTarget((each) => ({
								...each,
								finished_minutes: finishedInRange(kept),
							}))
						}
						disabled={target === null}
					/>
				</Row>
			</Part>
			<ResetRow note={note} disabled={isDefault} onReset={reset} />
		</Section>
	);
};
