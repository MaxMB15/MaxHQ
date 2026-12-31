// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import type { ReactNode } from "react";

/** The line over a view: what it's on, and its buttons. */
export const ViewTitle = ({ children, actions }: { children: ReactNode; actions?: ReactNode }) => (
	<div className="flex h-7 shrink-0 items-center gap-0.5 pr-1.5 pl-3">
		<h2 className="min-w-0 flex-1 truncate text-[11px] font-[650] tracking-[0.03em] text-muted-foreground uppercase">
			{children}
		</h2>
		{actions}
	</div>
);
