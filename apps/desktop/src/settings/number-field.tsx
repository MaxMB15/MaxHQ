// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A number field of a settings row, such as a port or a number of days.

import { useI18n } from "@maxhq/shared/i18n";
import { type KeyboardEvent, useState } from "react";

import { cn } from "@/lib/utils";

import { FIELD } from "./controls";

/** The look of a field for a number, with a red edge while what's in it can't be saved. */
export const NUMBER_FIELD = cn(
	FIELD,
	"text-right tabular-nums aria-invalid:border-status-error aria-invalid:focus:border-status-error"
);

/**
 * A number field. What you type stays here until you leave the field or
 * press Enter, so a half-typed number never reaches the device. What can't
 * be saved stays too, marked, so you can correct it. Esc puts back what the
 * device has.
 */
export const NumberField = ({
	label,
	value,
	unit,
	disabled,
	onCommit,
	onRevert,
}: {
	label: string;
	value: number;
	/** What follows the field, such as "days". */
	unit?: string;
	disabled: boolean;
	/** Takes what you typed, once you're done with it, and says whether it can be saved. */
	onCommit: (text: string) => boolean;
	/** Esc took back what you typed, so nothing about it needs saying any more. */
	onRevert: () => void;
}) => {
	useI18n();
	const [typed, setTyped] = useState<{ text: string; from: number; wrong: boolean } | null>(null);
	// Typing from before a save elsewhere is dropped, not saved over it.
	const draft = typed && typed.from === value ? typed : null;
	const commit = () => {
		if (draft === null) return;
		setTyped(onCommit(draft.text) ? null : { ...draft, wrong: true });
	};
	return (
		<span className="flex items-center gap-2 text-xs text-muted-foreground">
			<input
				aria-label={label}
				aria-invalid={draft?.wrong || undefined}
				inputMode="numeric"
				value={draft?.text ?? String(value)}
				onChange={(e) => setTyped({ text: e.target.value, from: value, wrong: false })}
				onBlur={commit}
				onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
					if (e.key === "Enter") commit();
					if (e.key === "Escape" && draft !== null) {
						e.preventDefault();
						e.stopPropagation();
						setTyped(null);
						onRevert();
					}
				}}
				spellCheck={false}
				autoComplete="off"
				disabled={disabled}
				className={cn(NUMBER_FIELD, "w-[64px]")}
			/>
			{unit}
		</span>
	);
};
