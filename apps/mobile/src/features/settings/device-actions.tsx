// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A device's Actions card: what its maxd does when an agent there asks you
// to do something, as the desktop's card has it. The reminders are a list
// of times; each other value is a picker of presets with Custom… after
// them. Each change saves all of the device's settings with this part
// changed, and Reset to default puts every value back at once. A maxd from
// before actions keeps none of them, so the rows stay off and say so.

import { useI18n } from "@maxhq/shared/i18n";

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
	keepsActionSettings,
	maxOpenOptions,
	REMINDER_PRESETS,
	rememberOptions,
	secretOptions,
} from "@maxhq/shared/actions/settings";
import { MOST_REMINDERS, RANGES } from "@maxhq/shared/settings/custom-number";

import { Button } from "../../ui/Button";
import { Card } from "../../ui/Card";
import { Buttons, CardBody } from "../devices/section";
import { PresetRow } from "./custom-value";
import { type CardProps, isOff, PartNote } from "./device-parts";
import { TimeList } from "./time-list";

/** The pickers after the reminders, in the desktop's order. */
const PICKERS = [
	{ field: "fallback_minutes", options: fallbackOptions, range: RANGES.fallback },
	{
		field: "fallback_reminder_minutes",
		options: fallbackReminderOptions,
		range: RANGES.fallbackReminder,
	},
	{ field: "expiry_hours", options: expiryOptions, range: RANGES.expiry },
	{ field: "hold_seconds", options: holdOptions, range: RANGES.hold },
	{ field: "secret_hours", options: secretOptions, range: RANGES.secret },
	{ field: "check_seconds", options: checkOptions, range: RANGES.check },
	{ field: "max_open", options: maxOpenOptions, range: RANGES.maxOpen },
	{ field: "remember_hours", options: rememberOptions, range: RANGES.remember },
] as const;

/** Each picker's label and hint, in the interface's language. */
const wordsOf = (field: (typeof PICKERS)[number]["field"]): { label: string; hint: string } => {
	switch (field) {
		case "fallback_minutes":
			return {
				label: ACTION_SETTING_WORDS.fallback,
				hint: ACTION_SETTING_WORDS.fallbackHint,
			};
		case "fallback_reminder_minutes":
			return {
				label: ACTION_SETTING_WORDS.fallbackReminder,
				hint: ACTION_SETTING_WORDS.fallbackReminderHint,
			};
		case "expiry_hours":
			return { label: ACTION_SETTING_WORDS.expiry, hint: ACTION_SETTING_WORDS.expiryHint };
		case "hold_seconds":
			return { label: ACTION_SETTING_WORDS.hold, hint: ACTION_SETTING_WORDS.holdHint };
		case "secret_hours":
			return { label: ACTION_SETTING_WORDS.secret, hint: ACTION_SETTING_WORDS.secretHint };
		case "check_seconds":
			return { label: ACTION_SETTING_WORDS.check, hint: ACTION_SETTING_WORDS.checkHint };
		case "max_open":
			return { label: ACTION_SETTING_WORDS.maxOpen, hint: ACTION_SETTING_WORDS.maxOpenHint };
		case "remember_hours":
			return {
				label: ACTION_SETTING_WORDS.remember,
				hint: ACTION_SETTING_WORDS.rememberHint,
			};
	}
};

export const ActionsCard = ({ view, device, name, lets, why, saver }: CardProps) => {
	const { t } = useI18n();
	const { shown, save, noteFor } = saver;
	const current = filledActionSettings(shown.actions);
	const blocked =
		why.offline ??
		(keepsActionSettings(view, device)
			? null
			: t("{{name}}'s maxd is too old for these. Update it first.", { name }));
	const off = isOff(blocked, lets);
	const change = (next: Partial<ActionFields>) =>
		void save("actions", { actions: { ...current, ...next } });
	return (
		<Card title={ACTION_SETTING_WORDS.group} note={ACTION_SETTING_WORDS.groupHint}>
			<TimeList
				label={ACTION_SETTING_WORDS.reminders}
				sub={blocked ?? ACTION_SETTING_WORDS.remindersHint}
				times={current.reminders}
				presets={REMINDER_PRESETS}
				range={RANGES.reminder}
				most={MOST_REMINDERS}
				least={0}
				off={off}
				onChange={(reminders) => change({ reminders })}
			/>
			{PICKERS.map(({ field, options, range }) => {
				const words = wordsOf(field);
				return (
					<PresetRow
						key={field}
						label={words.label}
						sub={blocked ?? words.hint}
						value={current[field]}
						options={options(current[field])}
						range={range}
						off={off}
						onSave={(value) => change({ [field]: value })}
					/>
				);
			})}
			{isDefaultActionSettings(current) ? null : (
				<CardBody>
					<Buttons>
						<Button
							label={ACTION_SETTING_WORDS.reset}
							small
							disabled={off}
							onPress={() => change(DEFAULT_ACTION_SETTINGS)}
						/>
					</Buttons>
				</CardBody>
			)}
			<PartNote note={noteFor("actions")} />
		</Card>
	);
};
