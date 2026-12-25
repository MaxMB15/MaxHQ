// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Something beside a conversation that folds to one line in a low pane, with
// how many things it holds, and opens on a click. In any other pane it shows
// as it is, with no line. See `low` in globals.css.

import { ChevronDown } from "lucide-react";
import { type ReactNode, useId, useState } from "react";

import { cn } from "@/lib/utils";
import { formatNumber, useI18n } from "@maxhq/shared/i18n";

export const LowFold = ({
	label,
	count,
	className,
	children,
}: {
	/** What it holds, such as "Automations". */
	label: string;
	count: number;
	/** Where the line sits. */
	className?: string;
	children: ReactNode;
}) => {
	useI18n();
	const body = useId();
	const [open, setOpen] = useState(false);
	return (
		<>
			<button
				type="button"
				aria-expanded={open}
				aria-controls={body}
				onClick={() => setOpen(!open)}
				className={cn(
					"hidden h-[22px] items-center gap-1.5 self-start rounded-[5px] text-[11.5px] text-muted-foreground hover:text-foreground low:flex",
					className
				)}
			>
				<ChevronDown
					aria-hidden
					size={12}
					strokeWidth={2.2}
					className={cn("shrink-0", !open && "-rotate-90")}
				/>
				{label} <span className="tabular-nums">{formatNumber(count)}</span>
			</button>
			<div id={body} className={open ? undefined : "low:hidden"}>
				{children}
			</div>
		</>
	);
};
