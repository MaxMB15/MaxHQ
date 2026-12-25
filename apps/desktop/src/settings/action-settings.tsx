// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The two cards about what waits on you, in Actions and approvals. Needs you
// is this Mac's: how long a new action's row pulses and what Later offers.
// Action timing is each device's, since its maxd keeps the clocks: the
// reminders, how long an optional action waits, when a required one closes
// and the rest, for the device picked at the top. Each has its own Reset to
// default, and every timing has its presets and a Custom… value.

import { useState } from "react";

import { setPromptPrefs, usePromptPrefs } from "@/app/prompt-prefs";
import { useServices, useViewOf } from "@/app/services";
import { Switch } from "@/components/ui/switch";

import {
	ACTION_SETTING_WORDS,
	type ActionFields,
	checkOptions,
	DEFAULT_ACTION_SETTINGS,
	expiryOptions,
	fallbackOptions,
	fallbackReminderOptions,
	filledActionSettings,
	holdOptions,
	isDefaultActionSettings,
	maxOpenOptions,
	PROMPT_PREF_WORDS,
	pulseOptions,
	rememberOptions,
	REMINDER_PRESETS,
	secretOptions,
} from "@maxhq/shared/actions/settings";
import type { DeviceId } from "@maxhq/shared/bindings";
import { t as translate, useI18n } from "@maxhq/shared/i18n";
import { useNow } from "@maxhq/shared/lib/clock";
import { accountDevices } from "@maxhq/shared/settings/accounts";
import {
	LATER_PRESETS,
	MOST_LATER,
	MOST_REMINDERS,
	RANGES,
} from "@maxhq/shared/settings/custom-number";
import { settingsWhy } from "@maxhq/shared/settings/device-settings";
import { defaultTiming, hourOptions, TIMING_RESET } from "@maxhq/shared/settings/prompt-prefs";
import { savePart, useDeviceSave } from "@maxhq/shared/settings/use-device-save";
import { deviceLive } from "@maxhq/shared/test-hosts/place";
import type { EntityKind, ViewState } from "@maxhq/shared/view/replica";

import { Row, Section } from "./controls";
import { DeviceSeg } from "./device-seg";
import { MinutesList, PresetPick, ResetRow } from "./preset-pick";
import { SettingPicker } from "./setting-picker";

/** The Needs you card's labels, as their keys, for the settings search and the guide. */
export const NEEDS_YOU_TERMS: readonly string[] = [
	"Pulse a new action for",
	"Later offers",
	"Tomorrow morning at",
	"Reset to default",
];

/** The Action timing card's labels, as their keys, for the settings search and the guide. */
export const ACTION_TIMING_TERMS: readonly string[] = [
	"Remind me",
	"Optional actions wait",
	"Remind me before the fallback",
	"Close required actions after",
	"Wait for a quick answer",
	"Keep a secret's file",
	"Check every",
	"Open actions per agent",
	"Remember answers for",
	"Custom…",
	"Reset to default",
];

// What the timings read from the view: the devices, how they're reached,
// and their settings.
const KINDS: readonly EntityKind[] = ["device", "device_link", "device_settings"];

/** How a new action's row pulses and what Later offers, on this Mac. */
export const NeedsYouCard = () => {
	useI18n();
	const prefs = usePromptPrefs();
	return (
		<Section title={translate("Needs you")}>
			<Row title={PROMPT_PREF_WORDS.pulse} sub={PROMPT_PREF_WORDS.pulseHint}>
				<PresetPick
					label={PROMPT_PREF_WORDS.pulse}
					value={prefs.pulseMinutes}
					options={pulseOptions(prefs.pulseMinutes)}
					range={RANGES.pulse}
					onPick={(pulseMinutes) => setPromptPrefs({ ...prefs, pulseMinutes })}
				/>
			</Row>
			<Row title={PROMPT_PREF_WORDS.later} sub={PROMPT_PREF_WORDS.laterHint}>
				<MinutesList
					label={PROMPT_PREF_WORDS.later}
					values={prefs.laterMinutes}
					presets={LATER_PRESETS}
					range={RANGES.later}
					most={MOST_LATER}
					keepOne
					onChange={(laterMinutes) => setPromptPrefs({ ...prefs, laterMinutes })}
				/>
			</Row>
			<Row title={PROMPT_PREF_WORDS.morning}>
				<SettingPicker
					label={PROMPT_PREF_WORDS.morning}
					value={String(prefs.morningHour)}
					options={hourOptions()}
					onChange={(hour) => setPromptPrefs({ ...prefs, morningHour: Number(hour) })}
				/>
			</Row>
			<ResetRow
				disabled={defaultTiming(prefs)}
				onReset={() => setPromptPrefs({ ...prefs, ...TIMING_RESET })}
			/>
		</Section>
	);
};

/** The timings one device's maxd acts on. */
const TimingRows = ({
	view,
	device,
	name,
}: {
	view: ViewState;
	device: DeviceId;
	name: string;
}) => {
	useI18n();
	const now = useNow(5000);
	const live = deviceLive(view, device, now);
	const why = settingsWhy(view, device, name, live).actions;
	const saver = useDeviceSave(useServices().source, view, device);
	const actions = savePart(saver, "actions");
	const shown = filledActionSettings(saver.shown.actions);
	const save = <Key extends keyof ActionFields>(key: Key, value: ActionFields[Key]) =>
		actions.save({ ...shown, [key]: value }, key);
	const off = why !== null;
	const W = ACTION_SETTING_WORDS;
	return (
		<>
			{why ? (
				<p className="border-t border-sidebar-border px-4 py-2.5 text-[12px] text-muted-foreground">
					{why}
				</p>
			) : null}
			<Row title={W.reminders} sub={W.remindersHint} note={actions.noteFor("reminders")}>
				<MinutesList
					label={W.reminders}
					values={shown.reminders}
					presets={REMINDER_PRESETS}
					range={RANGES.reminder}
					most={MOST_REMINDERS}
					onChange={(reminders) => save("reminders", reminders)}
					disabled={off}
				/>
				<Switch
					aria-label={W.reminders}
					checked={shown.reminders.length > 0}
					disabled={off}
					onCheckedChange={(on) =>
						save("reminders", on ? [...DEFAULT_ACTION_SETTINGS.reminders] : [])
					}
				/>
			</Row>
			<Row title={W.fallback} sub={W.fallbackHint} note={actions.noteFor("fallback_minutes")}>
				<PresetPick
					label={W.fallback}
					value={shown.fallback_minutes}
					options={fallbackOptions(shown.fallback_minutes)}
					range={RANGES.fallback}
					onPick={(fallback_minutes) => save("fallback_minutes", fallback_minutes)}
					disabled={off}
				/>
			</Row>
			<Row
				title={W.fallbackReminder}
				sub={W.fallbackReminderHint}
				note={actions.noteFor("fallback_reminder_minutes")}
			>
				<PresetPick
					label={W.fallbackReminder}
					value={shown.fallback_reminder_minutes}
					options={fallbackReminderOptions(shown.fallback_reminder_minutes)}
					range={RANGES.fallbackReminder}
					onPick={(fallback_reminder_minutes) =>
						save("fallback_reminder_minutes", fallback_reminder_minutes)
					}
					disabled={off}
				/>
			</Row>
			<Row title={W.expiry} sub={W.expiryHint} note={actions.noteFor("expiry_hours")}>
				<PresetPick
					label={W.expiry}
					value={shown.expiry_hours}
					options={expiryOptions(shown.expiry_hours)}
					range={RANGES.expiry}
					onPick={(expiry_hours) => save("expiry_hours", expiry_hours)}
					disabled={off}
				/>
			</Row>
			<Row title={W.hold} sub={W.holdHint} note={actions.noteFor("hold_seconds")}>
				<PresetPick
					label={W.hold}
					value={shown.hold_seconds}
					options={holdOptions(shown.hold_seconds)}
					range={RANGES.hold}
					onPick={(hold_seconds) => save("hold_seconds", hold_seconds)}
					disabled={off}
				/>
			</Row>
			<Row title={W.secret} sub={W.secretHint} note={actions.noteFor("secret_hours")}>
				<PresetPick
					label={W.secret}
					value={shown.secret_hours}
					options={secretOptions(shown.secret_hours)}
					range={RANGES.secret}
					onPick={(secret_hours) => save("secret_hours", secret_hours)}
					disabled={off}
				/>
			</Row>
			<Row title={W.check} sub={W.checkHint} note={actions.noteFor("check_seconds")}>
				<PresetPick
					label={W.check}
					value={shown.check_seconds}
					options={checkOptions(shown.check_seconds)}
					range={RANGES.check}
					onPick={(check_seconds) => save("check_seconds", check_seconds)}
					disabled={off}
				/>
			</Row>
			<Row title={W.maxOpen} sub={W.maxOpenHint} note={actions.noteFor("max_open")}>
				<PresetPick
					label={W.maxOpen}
					value={shown.max_open}
					options={maxOpenOptions(shown.max_open)}
					range={RANGES.maxOpen}
					onPick={(max_open) => save("max_open", max_open)}
					disabled={off}
				/>
			</Row>
			<Row title={W.remember} sub={W.rememberHint} note={actions.noteFor("remember_hours")}>
				<PresetPick
					label={W.remember}
					value={shown.remember_hours}
					options={rememberOptions(shown.remember_hours)}
					range={RANGES.remember}
					onPick={(remember_hours) => save("remember_hours", remember_hours)}
					disabled={off}
				/>
			</Row>
			<ResetRow
				note={actions.noteFor()}
				disabled={off || isDefaultActionSettings(shown)}
				onReset={() =>
					actions.save({
						...DEFAULT_ACTION_SETTINGS,
						reminders: [...DEFAULT_ACTION_SETTINGS.reminders],
					})
				}
			/>
		</>
	);
};

/** The timings each device's maxd acts on, for the device picked at the top. */
export const ActionTimingCard = () => {
	useI18n();
	const view = useViewOf(KINDS);
	const devices = accountDevices(view);
	const [picked, setPicked] = useState<DeviceId | null>(null);
	const device = devices.find((each) => each.device === picked) ?? devices[0];
	return (
		<Section title={translate("Action timing")} hint={translate("Kept by each device's maxd")}>
			<p className="px-4 pb-1 text-[12px] text-muted-foreground">
				{ACTION_SETTING_WORDS.groupHint}
			</p>
			{devices.length > 1 ? (
				<div className="px-4 pt-1 pb-2.5">
					<DeviceSeg devices={devices} value={device?.device} onPick={setPicked} />
				</div>
			) : null}
			{device ? (
				<TimingRows
					key={device.device}
					view={view}
					device={device.device}
					name={device.name}
				/>
			) : (
				<p className="border-t border-sidebar-border px-4 py-3 text-[12px] text-muted-foreground">
					{translate("Connect a device to change these.")}
				</p>
			)}
		</Section>
	);
};
