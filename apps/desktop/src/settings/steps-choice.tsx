// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The choices of Steps of a finished turn, side by side, each over a small
// example of the same turn as it leaves it.

import { ChevronRight } from "lucide-react";
import { useId } from "react";

import { cn } from "@/lib/utils";
import { t as translate, useI18n } from "@maxhq/shared/i18n";
import {
	type ExampleLine,
	STEPS_LABEL,
	STEPS_NAMES,
	STEPS_NOTES,
	STEPS_SHOWN,
	stepsExample,
} from "@maxhq/shared/settings/steps";
import type { StepsShown } from "@maxhq/shared/timeline/folds";

const LOOK: Record<ExampleLine["look"], string> = {
	you: "self-end rounded-md border border-track bg-secondary px-1.5 py-0.5 text-foreground",
	agent: "text-foreground",
	step: "font-mono text-[10px] text-muted-foreground",
	fold: "inline-flex items-center gap-1 text-muted-foreground",
};

/** A turn as `shown` leaves it, too small to work, and for the eyes alone. */
const Example = ({ shown }: { shown: StepsShown }) => (
	<span
		aria-hidden
		className="flex min-h-[112px] flex-col items-start gap-1 rounded-md border border-border bg-background p-2 text-[10.5px] leading-[1.35]"
	>
		{stepsExample(shown).map(({ id, look, text }) => (
			<span key={id} className={cn("max-w-full", LOOK[look])}>
				{text}
				{look === "fold" ? <ChevronRight size={8} strokeWidth={2.4} /> : null}
			</span>
		))}
	</span>
);

/** The three choices. */
export const StepsChoice = ({
	value,
	onChange,
}: {
	value: StepsShown;
	onChange: (shown: StepsShown) => void;
}) => {
	useI18n();
	const name = useId();
	return (
		<div
			role="radiogroup"
			aria-label={translate(STEPS_LABEL)}
			className="grid grid-cols-[repeat(auto-fit,minmax(170px,1fr))] gap-2.5 px-4 pb-3.5"
		>
			{STEPS_SHOWN.map((shown) => (
				<label
					key={shown}
					className="flex cursor-pointer flex-col gap-2 rounded-lg border border-border bg-subpanel p-2.5 hover:border-input has-checked:border-primary has-focus-visible:ring-2 has-focus-visible:ring-ring"
				>
					<Example shown={shown} />
					<span className="flex items-start gap-2">
						<input
							type="radio"
							name={name}
							checked={value === shown}
							onChange={() => onChange(shown)}
							aria-labelledby={`${name}-${shown}`}
							aria-describedby={`${name}-${shown}-note`}
							className="mt-0.5 shrink-0 cursor-pointer accent-primary outline-none"
						/>
						<span className="flex min-w-0 flex-col gap-0.5">
							<span id={`${name}-${shown}`} className="text-[12.5px] text-foreground">
								{translate(STEPS_NAMES[shown])}
							</span>
							<span
								id={`${name}-${shown}-note`}
								className="text-xs text-muted-foreground"
							>
								{translate(STEPS_NOTES[shown])}
							</span>
						</span>
					</span>
				</label>
			))}
		</div>
	);
};
