// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A field for a branch, for what one starts from, or for a repository to
// clone. It's free text, and as you type it suggests the names that match, a
// branch with its PR or that an agent works on it.

import { Autocomplete } from "@base-ui/react/autocomplete";
import { useMemo, useState } from "react";

import { cn } from "@/lib/utils";
import { type Suggestion, branchTag, filterBranches } from "@maxhq/shared/new-agent/branch";

import { AGENT_FIELD } from "./agent-pickers";

/** The field, with what it suggests and a note under it. */
export const SuggestField = ({
	label,
	value,
	onChange,
	suggestions,
	placeholder,
	bad = false,
	note = null,
	disabled = false,
	autoFocus = false,
}: {
	label: string;
	value: string;
	onChange: (value: string) => void;
	suggestions: readonly Suggestion[];
	placeholder: string;
	/** Whether it can't be used as it is, which the form says why. */
	bad?: boolean;
	note?: string | null;
	disabled?: boolean;
	autoFocus?: boolean;
}) => {
	const shown = useMemo(() => filterBranches(suggestions, value), [suggestions, value]);
	// An open list hides the rest of the form from screen readers, so it
	// opens only when something matches.
	const [open, setOpen] = useState(false);
	// Text that matched nothing leaves it asking to open, which a field that
	// empties as it turns off would do.
	if (disabled && open) setOpen(false);
	return (
		<div className="flex min-w-0 flex-1 flex-col gap-1.5">
			<Autocomplete.Root
				items={suggestions}
				filteredItems={shown}
				open={open && shown.length > 0}
				onOpenChange={setOpen}
				value={value}
				onValueChange={(next) => onChange(next)}
				itemToStringValue={(s: Suggestion) => s.name}
				disabled={disabled}
			>
				<label className="flex flex-col gap-1.5">
					<span className="text-[11.5px] font-[550] text-secondary-foreground">
						{label}
					</span>
					<Autocomplete.Input
						placeholder={placeholder}
						autoFocus={autoFocus}
						spellCheck={false}
						autoComplete="off"
						aria-invalid={bad}
						className={cn(
							AGENT_FIELD,
							"h-8 font-mono text-xs aria-invalid:border-status-error/60 disabled:opacity-60"
						)}
					/>
				</label>
				<Autocomplete.Portal>
					<Autocomplete.Positioner
						sideOffset={6}
						align="start"
						className="z-[140] outline-none"
					>
						<Autocomplete.Popup className="max-h-[min(280px,var(--available-height))] w-(--anchor-width) overflow-y-auto rounded-[10px] border border-input bg-popover p-[5px] text-foreground shadow-menu outline-none">
							<Autocomplete.List className="flex flex-col">
								{(s: Suggestion) => {
									const tag = branchTag(s);
									return (
										<Autocomplete.Item
											key={s.name}
											value={s}
											className="flex cursor-default items-center gap-2.5 rounded-md px-2 py-[6px] outline-none select-none data-highlighted:bg-accent"
										>
											<span className="min-w-0 flex-1 truncate font-mono text-xs">
												{s.name}
											</span>
											{tag ? (
												<span className="h-[18px] shrink-0 rounded-[4px] bg-border px-1.5 text-[10.5px] leading-[18px] text-secondary-foreground">
													{tag}
												</span>
											) : null}
										</Autocomplete.Item>
									);
								}}
							</Autocomplete.List>
						</Autocomplete.Popup>
					</Autocomplete.Positioner>
				</Autocomplete.Portal>
			</Autocomplete.Root>
			{note ? <p className="text-[11.5px] text-muted-foreground">{note}</p> : null}
		</div>
	);
};
