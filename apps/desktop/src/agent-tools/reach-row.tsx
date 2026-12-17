// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A row in the access sheets: what a grant reaches, or who reaches an
// agent, with what it allows or a button beside it.

import { useI18n } from "@maxhq/shared/i18n";

import type { ReactNode } from "react";

/** One row of what a grant reaches: a name, a line under it, and what it allows. */
export const ReachRow = ({
	title,
	detail,
	tag,
	children,
}: {
	title: string;
	detail: string;
	tag?: string;
	children: ReactNode;
}) => {
	useI18n();
	return (
		<li className="flex min-w-0 items-center gap-3 rounded-[8px] border border-border bg-subpanel px-3 py-2">
			<span className="flex min-w-0 flex-1 flex-col">
				<span className="flex min-w-0 items-center gap-1.5 text-[12.5px] font-[550] text-foreground">
					{tag ? (
						<span className="rounded-[4px] bg-secondary px-1 text-[10.5px] font-[600] text-secondary-foreground">
							{tag}
						</span>
					) : null}
					<span className="truncate">{title}</span>
				</span>
				<span className="truncate text-[11px] text-muted-foreground">{detail}</span>
			</span>
			{children}
		</li>
	);
};
