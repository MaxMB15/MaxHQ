// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Lines to read before you agree to what they do, such as a repository's
// own git settings: each in full, as it is, in a box of its own.

import { cn } from "@/lib/utils";

export const LineList = ({
	label,
	items,
	className,
}: {
	label: string;
	items: readonly string[];
	className?: string;
}) => (
	<ul
		aria-label={label}
		className={cn(
			"flex flex-col gap-1 rounded-[8px] border border-track bg-subpanel px-3 py-2.5 font-mono text-[11.5px] text-foreground select-text",
			className
		)}
	>
		{items.map((item) => (
			<li key={item} className="break-all">
				{item}
			</li>
		))}
	</ul>
);
