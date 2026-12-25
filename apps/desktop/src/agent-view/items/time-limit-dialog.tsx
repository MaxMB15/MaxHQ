// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The dialog a card's Time limit opens: how long to allow what it asks, from
// a quick pick or hours and minutes, with when that ends. Its button says
// what it gives, such as "Allow for 1 h", and follows the choice.

import { useI18n } from "@maxhq/shared/i18n";
import { useNow } from "@maxhq/shared/lib/clock";

import { useId, useState } from "react";

import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogClose,
	DialogFooter,
	DialogForm,
	DialogHeader,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { FIELD, Label, SEG, SEG_ITEM } from "@/settings/controls";
import {
	allowForLabel,
	durationLabel,
	endsAtLine,
	presetOf,
	TIME_LIMIT_PRESETS,
	type TimeLimitDraft,
	timeLimitDraft,
	timeLimitFrom,
} from "@maxhq/shared/agent-access/time-limit";

const Form = ({
	what,
	onConfirm,
}: {
	what: string | null;
	onConfirm: (minutes: number) => void;
}) => {
	const { t } = useI18n();
	const id = useId();
	const now = useNow(30_000);
	const [draft, setDraft] = useState<TimeLimitDraft>(() => timeLimitDraft());
	const parsed = timeLimitFrom(draft);
	const preset = presetOf(draft);
	const submit = () => {
		if ("ok" in parsed) onConfirm(parsed.ok);
	};
	return (
		<DialogForm onSubmit={submit}>
			<DialogHeader
				title={t("Time limit")}
				description={
					what === null
						? t("It asks you again once the time is up.")
						: t("{{what}}. It asks you again once the time is up.", { what })
				}
			/>
			<div role="group" aria-label={t("Quick picks")} className={SEG}>
				{TIME_LIMIT_PRESETS.map((minutes) => (
					<button
						key={minutes}
						type="button"
						aria-pressed={preset === minutes}
						onClick={() => setDraft(timeLimitDraft(minutes))}
						className={SEG_ITEM}
					>
						{durationLabel(minutes)}
					</button>
				))}
			</div>
			<div className="grid grid-cols-2 gap-3">
				<label className="flex min-w-0 flex-col gap-1.5" htmlFor={`${id}-hours`}>
					<Label>{t("Hours")}</Label>
					<input
						id={`${id}-hours`}
						inputMode="numeric"
						autoComplete="off"
						spellCheck={false}
						value={draft.hours}
						onChange={(e) => setDraft({ ...draft, hours: e.target.value })}
						className={cn(FIELD, "tabular-nums")}
					/>
				</label>
				<label className="flex min-w-0 flex-col gap-1.5" htmlFor={`${id}-minutes`}>
					<Label>{t("Minutes")}</Label>
					<input
						id={`${id}-minutes`}
						inputMode="numeric"
						autoComplete="off"
						spellCheck={false}
						value={draft.minutes}
						onChange={(e) => setDraft({ ...draft, minutes: e.target.value })}
						className={cn(FIELD, "tabular-nums")}
					/>
				</label>
			</div>
			{"ok" in parsed ? (
				<p className="text-[12px] text-secondary-foreground tabular-nums">
					{endsAtLine(parsed.ok, now)}
				</p>
			) : (
				<p role="alert" className="text-[11.5px] text-status-error-text">
					{parsed.error}
				</p>
			)}
			<DialogFooter>
				<DialogClose>{t("Cancel")}</DialogClose>
				<Button tone="primary" type="submit" disabled={!("ok" in parsed)}>
					{"ok" in parsed ? allowForLabel(parsed.ok) : t("Allow")}
				</Button>
			</DialogFooter>
		</DialogForm>
	);
};

/**
 * Asks how long to allow what a card asks, open while `open` is. `what`
 * names it, such as "iOS Simulator on Mac". Confirming gives the minutes;
 * the caller closes it and answers.
 */
export const TimeLimitDialog = ({
	open,
	onOpenChange,
	what = null,
	onConfirm,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	what?: string | null;
	onConfirm: (minutes: number) => void;
}) => (
	<Dialog size="sm" open={open} onOpenChange={onOpenChange}>
		<Form what={what} onConfirm={onConfirm} />
	</Dialog>
);
