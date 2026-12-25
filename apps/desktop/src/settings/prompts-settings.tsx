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

import { Menu } from "@base-ui/react/menu";
import { ClipboardCheck, MessageCircleQuestionMark, Plus, X } from "lucide-react";
import { type KeyboardEvent, useId, useRef, useState } from "react";

import { usePromptPrefs, setPromptPrefs } from "@/app/prompt-prefs";
import { useServices, useViewOf } from "@/app/services";
import { useTheme } from "@/app/theme";
import { themeStyle } from "@/app/theme-tokens";
import { ACCENT, PrimaryButton, WaitingCard } from "@/agent-view/items/card";
import { Switch } from "@/components/ui/switch";
import { MENU_ITEM, MENU_POPUP } from "@/composer/pickers";
import { cn } from "@/lib/utils";
import { Picker } from "@/new-agent/picker";
import { ACTION_WORDS } from "@maxhq/shared/actions/actions";
import { type PromptSlot, PROMPT_SLOTS } from "@maxhq/shared/actions/colors";
import {
	ACTION_SETTING_WORDS,
	type ActionFields,
	checkOptions,
	DEFAULT_ACTION_SETTINGS,
	DEFAULT_PROMPT_PREFS,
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
	type PromptPrefs,
	promptColorIn,
	pulseOptions,
	REMINDER_PRESETS,
	rememberOptions,
	secretOptions,
	swatchText,
} from "@maxhq/shared/actions/settings";
import type { DeviceId } from "@maxhq/shared/bindings";
import type { EntityKind, ViewState } from "@maxhq/shared/view/replica";
import { t as translate, useI18n } from "@maxhq/shared/i18n";
import { useNow } from "@maxhq/shared/lib/clock";
import type { Option } from "@maxhq/shared/new-agent/spec";
import { accountDevices } from "@maxhq/shared/settings/accounts";
import { settingsWhy } from "@maxhq/shared/settings/device-settings";
import { minutesText } from "@maxhq/shared/settings/minutes";
import { savePart, useDeviceSave } from "@maxhq/shared/settings/use-device-save";
import { deviceLive } from "@maxhq/shared/test-hosts/place";
import type { Theme } from "@maxhq/shared/theme/theme";

import { FIELD, Part, Row, SECONDARY, SEG, SEG_ITEM, Section, StatusNote } from "./controls";
import type { Note } from "./result";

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

/** The value a picker's Custom… entry has, which no preset uses. */
const CUSTOM = "custom";

/** The times Later and the reminders offer to add, in minutes. */
const LATER_PRESETS = [5, 10, 15, 30, 60, 120, 180, 240, 480] as const;

/** The most Later times this Mac keeps, as the stored picks read back. */
const MAX_LATER = 6;

/** The most reminders a device keeps. */
const MAX_REMINDERS = 8;

/** The longest custom time to add to a list, in minutes: a week. */
const WEEK_MINUTES = 7 * 24 * 60;

// The reset button of a group, quieter than the controls it resets.
const RESET = cn(SECONDARY, "h-7 px-2.5 text-[12px]");

/** A footer under a group with its Reset to default, and how a save went. */
export const ResetRow = ({
	onReset,
	disabled,
	note,
}: {
	onReset: () => void;
	disabled: boolean;
	note?: Note | null;
}) => {
	useI18n();
	return (
		<div className="flex items-center justify-end gap-2.5 border-t border-sidebar-border px-4 py-2.5">
			<StatusNote note={note ?? null} />
			<button type="button" className={RESET} disabled={disabled} onClick={onReset}>
				{ACTION_SETTING_WORDS.reset}
			</button>
		</div>
	);
};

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
	const kept =
		prefs.question === DEFAULT_PROMPT_PREFS.question &&
		prefs.action === DEFAULT_PROMPT_PREFS.action;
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
				disabled={kept}
				onReset={() =>
					setPromptPrefs({
						...prefs,
						question: DEFAULT_PROMPT_PREFS.question,
						action: DEFAULT_PROMPT_PREFS.action,
					})
				}
			/>
		</Part>
	);
};

// Times.

/** How a custom time is typed: its unit, and the least and most it takes. */
export type Custom = { readonly unit: string; readonly least: number; readonly most: number };

export const minutes = (least: number, most: number): Custom => ({
	get unit() {
		return translate("minutes");
	},
	least,
	most,
});

const hours = (least: number, most: number): Custom => ({
	get unit() {
		return translate("hours");
	},
	least,
	most,
});

export const seconds = (least: number, most: number): Custom => ({
	get unit() {
		return translate("seconds");
	},
	least,
	most,
});

/** A whole number typed for a custom time, or why it isn't one. */
const typedNumber = (
	text: string,
	custom: Custom
): { ok: true; value: number } | { ok: false; reason: string } => {
	const value = Number(text.trim());
	if (!text.trim() || !Number.isInteger(value))
		return { ok: false, reason: translate("Type a whole number.") };
	if (value < custom.least || value > custom.most)
		return {
			ok: false,
			reason: translate("Pick from {{least, number}} to {{most, number}}.", {
				least: custom.least,
				most: custom.most,
			}),
		};
	return { ok: true, value };
};

/**
 * Whether a field for a custom value shows in place of the list it was
 * picked from, and who has the focus around that. A list that closes gives
 * the focus back to its button, and with the button gone to whatever had it
 * before, such as the composer behind the window. So it keeps out of the
 * way once `start` ran, and the field takes the focus as it shows. After the
 * field the button takes it back.
 */
const useTyping = () => {
	const [typing, setTyping] = useState(false);
	const [typed, setTyped] = useState(false);
	const started = useRef(false);
	return {
		typing,
		start: () => {
			started.current = true;
			setTyping(true);
		},
		stop: () => {
			started.current = false;
			setTyping(false);
			setTyped(true);
		},
		/** For the list, which asks as it closes. */
		finalFocus: () => !started.current,
		/** For the list's button. */
		autoFocus: typed,
	};
};

/** A number typed in place of a picker, for Custom…. Enter keeps it and Esc leaves it. */
const CustomNumber = ({
	label,
	start,
	custom,
	onDone,
	onCancel,
}: {
	label: string;
	start: number;
	custom: Custom;
	onDone: (value: number) => void;
	onCancel: () => void;
}) => {
	useI18n();
	const [text, setText] = useState(String(start));
	const [wrong, setWrong] = useState<string | null>(null);
	const commit = () => {
		const typed = typedNumber(text, custom);
		if (typed.ok) onDone(typed.value);
		else setWrong(typed.reason);
	};
	return (
		<span className="flex items-center gap-2 text-xs text-muted-foreground">
			{wrong ? (
				<span role="alert" className="text-[11.5px] text-status-error-text">
					{wrong}
				</span>
			) : null}
			<input
				aria-label={label}
				autoFocus
				inputMode="numeric"
				value={text}
				spellCheck={false}
				autoComplete="off"
				onChange={(event) => {
					setText(event.target.value);
					setWrong(null);
				}}
				onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
					if (event.key === "Enter") {
						event.preventDefault();
						commit();
					} else if (event.key === "Escape") {
						event.preventDefault();
						event.stopPropagation();
						onCancel();
					}
				}}
				className={cn(FIELD, "h-7 w-[72px] text-right tabular-nums")}
			/>
			{custom.unit}
			<button type="button" className={RESET} onClick={commit}>
				{translate("OK")}
			</button>
		</span>
	);
};

/** A picker of presets with Custom… after them, which turns it into a field. */
export const PresetPick = ({
	label,
	value,
	options,
	custom,
	onPick,
	disabled = false,
}: {
	label: string;
	value: number;
	options: readonly Option[];
	custom: Custom;
	onPick: (value: number) => void;
	disabled?: boolean;
}) => {
	useI18n();
	const { typing, start, stop, finalFocus, autoFocus } = useTyping();
	if (typing && !disabled) {
		return (
			<CustomNumber
				label={label}
				start={value}
				custom={custom}
				onDone={(typed) => {
					stop();
					onPick(typed);
				}}
				onCancel={stop}
			/>
		);
	}
	return (
		<Picker
			label={label}
			value={String(value)}
			options={[...options, { value: CUSTOM, label: PROMPT_PREF_WORDS.custom }]}
			onChange={(picked) => {
				if (picked === CUSTOM) start();
				else onPick(Number(picked));
			}}
			finalFocus={finalFocus}
			autoFocus={autoFocus}
			disabled={disabled}
		/>
	);
};

/**
 * Times in minutes as chips, each with its ×, and Add with the presets not
 * there yet and Custom…. `keepOne` keeps the last chip, for a list that
 * can't be empty.
 */
const MinutesList = ({
	label,
	values,
	presets,
	most,
	keepOne = false,
	onChange,
	disabled = false,
}: {
	label: string;
	values: readonly number[];
	presets: readonly number[];
	/** How many it holds at most. */
	most: number;
	keepOne?: boolean;
	onChange: (values: number[]) => void;
	disabled?: boolean;
}) => {
	useI18n();
	const { typing, start, stop, finalFocus, autoFocus } = useTyping();
	const add = (value: number) => onChange([...new Set([...values, value])].sort((a, b) => a - b));
	const left = presets.filter((preset) => !values.includes(preset));
	return (
		<div
			role="group"
			aria-label={label}
			className="flex flex-wrap items-center justify-end gap-1.5"
		>
			{values.length === 0 ? (
				<span className="text-[12px] text-muted-foreground">{translate("None")}</span>
			) : null}
			{values.map((value) => (
				<span
					key={value}
					className="inline-flex h-6 items-center gap-1 rounded-full border border-input bg-secondary pr-1 pl-2.5 text-[12px] text-foreground"
				>
					{minutesText(value)}
					<button
						type="button"
						aria-label={translate("Remove {{time}}", { time: minutesText(value) })}
						disabled={disabled || (keepOne && values.length === 1)}
						onClick={() => onChange(values.filter((each) => each !== value))}
						className="grid size-4 cursor-pointer place-items-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground disabled:cursor-default disabled:opacity-40"
					>
						<X aria-hidden size={10} strokeWidth={2.6} />
					</button>
				</span>
			))}
			{typing && !disabled ? (
				<CustomNumber
					label={label}
					start={values[values.length - 1] ?? 30}
					custom={minutes(1, WEEK_MINUTES)}
					onDone={(typed) => {
						stop();
						add(typed);
					}}
					onCancel={stop}
				/>
			) : values.length < most ? (
				<Menu.Root>
					<Menu.Trigger
						autoFocus={autoFocus}
						disabled={disabled}
						className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-full border border-dashed border-input px-2.5 text-[12px] text-secondary-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-60"
					>
						<Plus aria-hidden size={11} strokeWidth={2.4} />
						{translate("Add")}
					</Menu.Trigger>
					<Menu.Portal>
						<Menu.Positioner
							side="bottom"
							align="end"
							sideOffset={6}
							className="z-[140]"
						>
							<Menu.Popup
								finalFocus={finalFocus}
								className={cn(MENU_POPUP, "w-auto min-w-[160px] text-[12.5px]")}
							>
								{left.map((preset) => (
									<Menu.Item
										key={preset}
										className={MENU_ITEM}
										label={minutesText(preset)}
										onClick={() => add(preset)}
									>
										{minutesText(preset)}
									</Menu.Item>
								))}
								<Menu.Item
									className={MENU_ITEM}
									label={PROMPT_PREF_WORDS.custom}
									onClick={start}
								>
									{PROMPT_PREF_WORDS.custom}
								</Menu.Item>
							</Menu.Popup>
						</Menu.Positioner>
					</Menu.Portal>
				</Menu.Root>
			) : null}
		</div>
	);
};

const HOURS: readonly Option[] = Array.from({ length: 24 }, (_, hour) => ({
	value: String(hour),
	label: `${String(hour).padStart(2, "0")}:00`,
}));

/** How a new action's row pulses and what Later offers, on this Mac. */
const NeedsYouPart = ({ prefs }: { prefs: PromptPrefs }) => {
	useI18n();
	const kept =
		prefs.pulseMinutes === DEFAULT_PROMPT_PREFS.pulseMinutes &&
		prefs.morningHour === DEFAULT_PROMPT_PREFS.morningHour &&
		prefs.laterMinutes.join() === DEFAULT_PROMPT_PREFS.laterMinutes.join();
	return (
		<Part title={translate("Needs you")}>
			<Row title={PROMPT_PREF_WORDS.pulse} sub={PROMPT_PREF_WORDS.pulseHint}>
				<PresetPick
					label={PROMPT_PREF_WORDS.pulse}
					value={prefs.pulseMinutes}
					options={pulseOptions(prefs.pulseMinutes)}
					custom={minutes(0, 24 * 60)}
					onPick={(pulseMinutes) => setPromptPrefs({ ...prefs, pulseMinutes })}
				/>
			</Row>
			<Row title={PROMPT_PREF_WORDS.later} sub={PROMPT_PREF_WORDS.laterHint}>
				<MinutesList
					label={PROMPT_PREF_WORDS.later}
					values={prefs.laterMinutes}
					presets={LATER_PRESETS}
					most={MAX_LATER}
					keepOne
					onChange={(laterMinutes) => setPromptPrefs({ ...prefs, laterMinutes })}
				/>
			</Row>
			<Row title={PROMPT_PREF_WORDS.morning}>
				<Picker
					label={PROMPT_PREF_WORDS.morning}
					value={String(prefs.morningHour)}
					options={HOURS}
					onChange={(hour) => setPromptPrefs({ ...prefs, morningHour: Number(hour) })}
				/>
			</Row>
			<ResetRow
				disabled={kept}
				onReset={() =>
					setPromptPrefs({
						...prefs,
						pulseMinutes: DEFAULT_PROMPT_PREFS.pulseMinutes,
						laterMinutes: DEFAULT_PROMPT_PREFS.laterMinutes,
						morningHour: DEFAULT_PROMPT_PREFS.morningHour,
					})
				}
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
					most={MAX_REMINDERS}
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
					custom={minutes(1, 1440)}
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
					custom={minutes(0, 1440)}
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
					custom={hours(0, 24 * 365)}
					onPick={(expiry_hours) => save("expiry_hours", expiry_hours)}
					disabled={off}
				/>
			</Row>
			<Row title={W.hold} sub={W.holdHint} note={actions.noteFor("hold_seconds")}>
				<PresetPick
					label={W.hold}
					value={shown.hold_seconds}
					options={holdOptions(shown.hold_seconds)}
					custom={seconds(0, 300)}
					onPick={(hold_seconds) => save("hold_seconds", hold_seconds)}
					disabled={off}
				/>
			</Row>
			<Row title={W.secret} sub={W.secretHint} note={actions.noteFor("secret_hours")}>
				<PresetPick
					label={W.secret}
					value={shown.secret_hours}
					options={secretOptions(shown.secret_hours)}
					custom={hours(1, 24 * 30)}
					onPick={(secret_hours) => save("secret_hours", secret_hours)}
					disabled={off}
				/>
			</Row>
			<Row title={W.check} sub={W.checkHint} note={actions.noteFor("check_seconds")}>
				<PresetPick
					label={W.check}
					value={shown.check_seconds}
					options={checkOptions(shown.check_seconds)}
					custom={seconds(2, 300)}
					onPick={(check_seconds) => save("check_seconds", check_seconds)}
					disabled={off}
				/>
			</Row>
			<Row title={W.maxOpen} sub={W.maxOpenHint} note={actions.noteFor("max_open")}>
				<PresetPick
					label={W.maxOpen}
					value={shown.max_open}
					options={maxOpenOptions(shown.max_open)}
					custom={{ unit: "", least: 1, most: 10 }}
					onPick={(max_open) => save("max_open", max_open)}
					disabled={off}
				/>
			</Row>
			<Row title={W.remember} sub={W.rememberHint} note={actions.noteFor("remember_hours")}>
				<PresetPick
					label={W.remember}
					value={shown.remember_hours}
					options={rememberOptions(shown.remember_hours)}
					custom={hours(1, 24 * 30)}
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
