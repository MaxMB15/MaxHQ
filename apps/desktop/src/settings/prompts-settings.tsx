// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The Prompts card in Notifications: everything about the cards and rows
// that wait on you. Its colors, for questions and for actions, pick from
// the app's palette or a color of your own, with both cards drawn in the
// light and the dark theme as you pick. How long a new action's row
// pulses and what Later offers are this Mac's too. Action timing is each
// device's, since its maxd keeps the clocks: the reminders, how long an
// optional action waits, when a required one closes and the rest, for the
// device picked at the top of that part. Each group has its own Reset to
// default, and every timing has its presets and a Custom… value.

import { ClipboardCheck, MessageCircleQuestionMark, Plus } from "lucide-react";
import { useId, useState } from "react";

import { ACCENT, PrimaryButton, WaitingCard } from "@/agent-view/items/card";
import { setPromptPrefs, usePromptPrefs } from "@/app/prompt-prefs";
import { useServices, useViewOf } from "@/app/services";
import { useTheme } from "@/app/theme";
import { themeStyle } from "@/app/theme-tokens";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";

import { ACTION_WORDS } from "@maxhq/shared/actions/actions";
import { PROMPT_SLOTS, type PromptSlot } from "@maxhq/shared/actions/colors";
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
	PROMPT_SWATCHES,
	type PromptColor,
	promptColorIn,
	type PromptPrefs,
	pulseOptions,
	rememberOptions,
	REMINDER_PRESETS,
	secretOptions,
	swatchText,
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
import {
	COLORS_RESET,
	defaultColors,
	defaultTiming,
	hourOptions,
	TIMING_RESET,
} from "@maxhq/shared/settings/prompt-prefs";
import { savePart, useDeviceSave } from "@maxhq/shared/settings/use-device-save";
import { deviceLive } from "@maxhq/shared/test-hosts/place";
import type { Theme } from "@maxhq/shared/theme/theme";
import type { EntityKind, ViewState } from "@maxhq/shared/view/replica";

import { Part, Row, Section, SEG, SEG_ITEM } from "./controls";
import { MinutesList, PresetPick, ResetRow } from "./preset-pick";
import { SettingPicker } from "./setting-picker";

/** The card's headings and labels, as their keys, for the settings search and the guide. */
export const PROMPTS_TERMS: readonly string[] = [
	"Prompts",
	"Colors",
	"Questions",
	"Actions",
	"Custom…",
	"Preview",
	"Needs you",
	"Pulse a new action for",
	"Later offers",
	"Tomorrow morning at",
	"Action timing",
	"Remind me",
	"Optional actions wait",
	"Remind me before the fallback",
	"Close required actions after",
	"Wait for a quick answer",
	"Keep a secret's file",
	"Check every",
	"Open actions per agent",
	"Remember answers for",
	"Reset to default",
];

// What the timings read from the view: the devices, how they're reached,
// and their settings.
const KINDS: readonly EntityKind[] = ["device", "device_link", "device_settings"];

// Colors.

/** The row of swatches for one prompt, and a color of your own after them. */
const SwatchPicker = ({
	label,
	value,
	theme,
	onPick,
}: {
	label: string;
	value: PromptColor;
	theme: Theme;
	onPick: (color: PromptColor) => void;
}) => {
	useI18n();
	const custom = value.startsWith("#");
	return (
		<div role="radiogroup" aria-label={label} className="flex items-center gap-1.5">
			{PROMPT_SWATCHES.map((swatch) => {
				const on = value === swatch.name;
				return (
					<button
						key={swatch.name}
						type="button"
						role="radio"
						aria-checked={on}
						aria-label={swatchText(swatch.name)}
						title={swatchText(swatch.name)}
						onClick={() => onPick(swatch.name)}
						className={cn(
							"grid size-[22px] cursor-pointer place-items-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring",
							on
								? "ring-2 ring-foreground-strong/70 ring-offset-2 ring-offset-card"
								: ""
						)}
					>
						<span
							aria-hidden
							className="size-4 rounded-full"
							style={{ backgroundColor: swatch[theme] }}
						/>
					</button>
				);
			})}
			<label
				title={PROMPT_PREF_WORDS.custom}
				className={cn(
					"relative grid size-[22px] cursor-pointer place-items-center rounded-full focus-within:ring-2 focus-within:ring-ring",
					custom && "ring-2 ring-foreground-strong/70 ring-offset-2 ring-offset-card"
				)}
			>
				<span
					aria-hidden
					className="grid size-4 place-items-center rounded-full border border-dashed border-muted-foreground text-muted-foreground"
					style={custom ? { backgroundColor: value, borderStyle: "solid" } : undefined}
				>
					{custom ? null : <Plus size={10} strokeWidth={2.6} />}
				</span>
				<input
					type="color"
					aria-label={`${label}, ${PROMPT_PREF_WORDS.custom}`}
					value={custom ? value : promptColorIn(value, theme)}
					onChange={(event) => onPick(event.target.value.toLowerCase() as PromptColor)}
					className="absolute inset-0 size-full cursor-pointer opacity-0"
				/>
			</label>
		</div>
	);
};

/** The two cards as they look now, in one theme. */
const PreviewPane = ({ theme }: { theme: Theme }) => {
	useI18n();
	return (
		<div
			style={themeStyle(theme)}
			className="flex min-w-0 flex-1 flex-col gap-2 rounded-[9px] border border-border bg-background p-2.5 text-foreground"
		>
			<span className="text-[10.5px] font-[600] tracking-[0.04em] text-muted-foreground uppercase">
				{theme === "light" ? translate("Light") : translate("Dark")}
			</span>
			<WaitingCard
				label={translate("A question for you")}
				icon={<MessageCircleQuestionMark size={15} strokeWidth={1.9} aria-hidden />}
				title={translate("A question for you")}
				name="Claude"
				since={null}
				still
			>
				<p className="text-[12px] text-foreground">
					{translate("Which runner should the login test use?")}
				</p>
			</WaitingCard>
			<WaitingCard
				label={ACTION_WORDS.card}
				lead={ACTION_WORDS.card}
				accent="action"
				icon={<ClipboardCheck size={15} strokeWidth={1.9} aria-hidden />}
				title={translate("Plug your iPhone into this Mac")}
				name="Claude"
				since={null}
				still
			>
				<div className="flex items-center gap-2">
					<span
						className={cn(
							"inline-flex h-5 items-center rounded-full border border-prompt-action/40 bg-prompt-action/12 px-2 text-[11.5px] font-semibold",
							ACCENT.action.text
						)}
					>
						{ACTION_WORDS.required}
					</span>
					<PrimaryButton hint={false}>{ACTION_WORDS.done}</PrimaryButton>
				</div>
			</WaitingCard>
		</div>
	);
};

const ColorsPart = ({ prefs }: { prefs: PromptPrefs }) => {
	useI18n();
	const theme = useTheme();
	const words: Record<PromptSlot, { title: string; hint: string }> = {
		question: {
			title: PROMPT_PREF_WORDS.questionColor,
			hint: PROMPT_PREF_WORDS.questionColorHint,
		},
		action: { title: PROMPT_PREF_WORDS.actionColor, hint: PROMPT_PREF_WORDS.actionColorHint },
	};
	return (
		<Part title={translate("Colors")} hint={translate("Green and orange by default")}>
			{PROMPT_SLOTS.map((slot) => (
				<Row key={slot} title={words[slot].title} sub={words[slot].hint}>
					<SwatchPicker
						label={words[slot].title}
						value={prefs[slot]}
						theme={theme}
						onPick={(color) => setPromptPrefs({ ...prefs, [slot]: color })}
					/>
				</Row>
			))}
			<div
				role="group"
				aria-label={translate("Preview")}
				// The cards only show; nothing in them takes a click or the focus.
				inert
				className="flex gap-2.5 border-t border-sidebar-border px-4 py-3"
			>
				<PreviewPane theme="light" />
				<PreviewPane theme="dark" />
			</div>
			<ResetRow
				disabled={defaultColors(prefs)}
				onReset={() => setPromptPrefs({ ...prefs, ...COLORS_RESET })}
			/>
		</Part>
	);
};

// Times.

/** How a new action's row pulses and what Later offers, on this Mac. */
const NeedsYouPart = ({ prefs }: { prefs: PromptPrefs }) => {
	useI18n();
	return (
		<Part title={translate("Needs you")}>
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
		</Part>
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
const TimingPart = () => {
	useI18n();
	const view = useViewOf(KINDS);
	const devices = accountDevices(view);
	const [picked, setPicked] = useState<DeviceId | null>(null);
	const id = useId();
	const device = devices.find((each) => each.device === picked) ?? devices[0];
	return (
		<Part title={translate("Action timing")} hint={translate("Kept by each device's maxd")}>
			<p id={id} className="px-4 pb-1 text-[12px] text-muted-foreground">
				{ACTION_SETTING_WORDS.groupHint}
			</p>
			{devices.length > 1 ? (
				<div className="px-4 pt-1 pb-2.5">
					<div role="group" aria-label={translate("Device")} className={SEG}>
						{devices.map((each) => (
							<button
								key={each.device}
								type="button"
								aria-pressed={each.device === device?.device}
								className={SEG_ITEM}
								onClick={() => setPicked(each.device)}
							>
								{each.name}
							</button>
						))}
					</div>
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
		</Part>
	);
};

/** The Prompts card: colors, Needs you and Later on this Mac, and each device's action timing. */
export const PromptsSettings = () => {
	useI18n();
	const prefs = usePromptPrefs();
	return (
		<Section title={PROMPT_PREF_WORDS.group}>
			<ColorsPart prefs={prefs} />
			<NeedsYouPart prefs={prefs} />
			<TimingPart />
		</Section>
	);
};
