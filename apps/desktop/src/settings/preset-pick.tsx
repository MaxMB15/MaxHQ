// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The controls of a setting that is a number: a picker of presets that
// Custom… turns into a field, a list of times to add to and take from, and
// the footer that puts a group back to its defaults.

import { Plus, X } from "lucide-react";
import { type KeyboardEvent, useRef, useState } from "react";

import { Menu, MenuItem, MenuPopup, MenuTrigger } from "@/components/ui/menu";
import { cn } from "@/lib/utils";

import { ACTION_SETTING_WORDS } from "@maxhq/shared/actions/settings";
import { t as translate, useI18n } from "@maxhq/shared/i18n";
import type { Option } from "@maxhq/shared/new-agent/spec";
import {
	addTime,
	CUSTOM,
	type Range,
	rangeHint,
	removeTime,
	timesToAdd,
	typedWhole,
	unitText,
	withCustom,
} from "@maxhq/shared/settings/custom-number";
import { minutesText } from "@maxhq/shared/settings/minutes";

import { SECONDARY, StatusNote } from "./controls";
import { NUMBER_FIELD } from "./number-field";
import type { Note } from "./result";
import { SettingPicker } from "./setting-picker";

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
	range,
	onDone,
	onCancel,
}: {
	label: string;
	start: number;
	range: Range;
	onDone: (value: number) => void;
	onCancel: () => void;
}) => {
	useI18n();
	const [text, setText] = useState(String(start));
	const [wrong, setWrong] = useState(false);
	const commit = () => {
		const typed = typedWhole(text, range, start);
		if (typed === null) setWrong(true);
		else onDone(typed);
	};
	return (
		<span className="flex items-center gap-2 text-xs text-muted-foreground">
			{wrong ? (
				<span role="alert" className="text-[11.5px] text-status-error-text">
					{rangeHint(range)}
				</span>
			) : null}
			<input
				aria-label={label}
				aria-invalid={wrong || undefined}
				autoFocus
				onFocus={(event) => event.target.select()}
				inputMode="numeric"
				value={text}
				spellCheck={false}
				autoComplete="off"
				onChange={(event) => {
					setText(event.target.value);
					setWrong(false);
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
				className={cn(NUMBER_FIELD, "h-7 w-[72px]")}
			/>
			{unitText(range.unit)}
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
	range,
	onPick,
	disabled = false,
}: {
	label: string;
	value: number;
	options: readonly Option[];
	range: Range;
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
				range={range}
				onDone={(typed) => {
					stop();
					onPick(typed);
				}}
				onCancel={stop}
			/>
		);
	}
	return (
		<SettingPicker
			label={label}
			value={String(value)}
			options={withCustom(options)}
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
export const MinutesList = ({
	label,
	values,
	presets,
	range,
	most,
	keepOne = false,
	onChange,
	disabled = false,
}: {
	label: string;
	values: readonly number[];
	presets: readonly number[];
	/** What a time you type may be. */
	range: Range;
	/** How many it holds at most. */
	most: number;
	keepOne?: boolean;
	onChange: (values: number[]) => void;
	disabled?: boolean;
}) => {
	useI18n();
	const { typing, start, stop, finalFocus, autoFocus } = useTyping();
	const add = (value: number) => onChange(addTime(values, value, most));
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
						onClick={() => onChange(removeTime(values, value))}
						className="hit grid size-4 cursor-pointer place-items-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground disabled:cursor-default disabled:opacity-40"
					>
						<X aria-hidden size={10} strokeWidth={2.6} />
					</button>
				</span>
			))}
			{typing && !disabled ? (
				<CustomNumber
					label={label}
					start={values[values.length - 1] ?? 30}
					range={range}
					onDone={(typed) => {
						stop();
						add(typed);
					}}
					onCancel={stop}
				/>
			) : values.length < most ? (
				<Menu>
					<MenuTrigger
						autoFocus={autoFocus}
						disabled={disabled}
						className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-full border border-dashed border-input px-2.5 text-[12px] text-secondary-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-60"
					>
						<Plus aria-hidden size={11} strokeWidth={2.4} />
						{translate("Add")}
					</MenuTrigger>
					<MenuPopup align="end" width="sm" finalFocus={finalFocus}>
						{timesToAdd(presets, values).map((preset) => (
							<MenuItem
								key={preset}
								label={minutesText(preset)}
								onClick={() => add(preset)}
							/>
						))}
						<MenuItem label={translate("Custom…")} onClick={start} />
					</MenuPopup>
				</Menu>
			) : null}
		</div>
	);
};
