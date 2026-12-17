// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What the Approvals page works out without React Native: which device its
// timing and mutes belong to, the watching device's choices, the range a
// typed time takes, and the saves Reset to default makes. The watch's
// settings live with each device, since its maxd acts on them, so a change
// saves that device's settings with this part changed, as the Mac does.

import { t } from "@maxhq/shared/i18n";

import {
	type DeviceId,
	type DeviceSettings,
	FINISHED_MINUTES_MAX,
	PIPELINE_DAYS_MAX,
	RUN_GATE_EVERY_MAX,
	RUN_GATE_EVERY_MIN,
	type RunGateWatch,
} from "@maxhq/shared/bindings";
import type { Option } from "@maxhq/shared/new-agent/spec";
import {
	DEFAULT_RUN_GATE_SETTINGS,
	holdsGithubSignIn,
	RUN_GATE_SETTING_WORDS,
	type RunGateFields,
	runGateSettingsOf,
	runGateWatches,
	sameRunGateSettings,
	watchDevices,
	watchingDevices,
	watchPick,
	watchStateText,
	withRunGates,
} from "@maxhq/shared/run-gates/settings";
import { deviceSettingsOf } from "@maxhq/shared/settings/device-settings";
import type { ViewState } from "@maxhq/shared/view/replica";
import { deviceName } from "@maxhq/shared/view/select";

import type { Range } from "./prompt-settings";

/** The seconds a typed time between checks may be, as maxd keeps them. */
export const EVERY_RANGE: Range = {
	unit: "seconds",
	low: RUN_GATE_EVERY_MIN,
	high: RUN_GATE_EVERY_MAX,
};

/** The minutes a typed time a finished run's card stays may be, as maxd keeps them. */
export const FINISHED_RANGE: Range = { unit: "minutes", low: 0, high: FINISHED_MINUTES_MAX };

/** The days a typed age limit for a GitLab pipeline may be, as maxd keeps them; 0 is Never. */
export const PIPELINE_DAYS_RANGE: Range = { unit: "count", low: 0, high: PIPELINE_DAYS_MAX };

/** The picker's value for no device picked. */
export const AUTO = "auto";

/**
 * The device the timing and the mutes belong to: the one you picked, else
 * the one that watches now, else one that holds your GitHub sign-in, which
 * would watch, else the first that can. None while no device can watch.
 */
export const targetDevice = (view: ViewState): DeviceId | null => {
	const pick = watchPick(view);
	if (pick !== AUTO) return pick;
	const devices = watchDevices(view);
	return (
		watchingDevices(view).find((device) => devices.includes(device)) ??
		devices.find((device) => holdsGithubSignIn(view, device)) ??
		devices[0] ??
		null
	);
};

/** How `device`'s watch stands, as it said, if it said. */
export const watchOf = (view: ViewState, device: DeviceId | null): RunGateWatch | undefined =>
	device === null ? undefined : runGateWatches(view).find((watch) => watch.device === device);

/**
 * The watching device's choices: Automatic, which names the device that
 * holds your sign-in when one does, then each device that can watch with
 * how its watch stands.
 */
export const pickOptions = (view: ViewState): Option[] => {
	const devices = watchDevices(view);
	const signedIn = devices.find((device) => holdsGithubSignIn(view, device));
	return [
		{
			value: AUTO,
			label: RUN_GATE_SETTING_WORDS.auto,
			detail: signedIn
				? t("Now {{device}}, which holds your GitHub sign-in", {
						device: deviceName(view, signedIn),
					})
				: RUN_GATE_SETTING_WORDS.autoHint,
		},
		...devices.map((device) => {
			const watch = watchOf(view, device);
			return {
				value: device,
				label: deviceName(view, device),
				...(watch ? { detail: watchStateText(watch.state) } : {}),
			};
		}),
	];
};

/** Whether every device's watch settings are the defaults, so Reset has nothing to do. */
export const allDefault = (view: ViewState): boolean =>
	watchDevices(view).every((device) =>
		sameRunGateSettings(runGateSettingsOf(view, device), DEFAULT_RUN_GATE_SETTINGS)
	);

/**
 * What Reset to default saves: each device that can watch back at no pick,
 * a check every minute, nothing muted, phones that may approve, an hour
 * for a finished run's card, and on GitLab the manual jobs a pipeline
 * waits on, for a week, with an approved deployment started. Only those
 * that differ.
 */
export const resetChanges = (
	view: ViewState
): { readonly device: DeviceId; readonly fields: RunGateFields }[] =>
	watchDevices(view).flatMap((device) =>
		sameRunGateSettings(runGateSettingsOf(view, device), DEFAULT_RUN_GATE_SETTINGS)
			? []
			: [{ device, fields: DEFAULT_RUN_GATE_SETTINGS }]
	);

/** `device`'s settings as a save sends them, with its watch settings as `fields`. */
export const savedSettings = (
	view: ViewState,
	device: DeviceId,
	fields: RunGateFields
): DeviceSettings => withRunGates({ device, ...deviceSettingsOf(view, device) }, fields);
