// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import type { ReactNode } from "react";

/**
 * A table that scrolls sideways when the screen is too narrow for it. It takes
 * keyboard focus, so the arrow keys can scroll it as well as a finger. A group,
 * not a region: the card around it is the landmark, under the same name.
 */
export const TableScroll = ({
	label,
	hidden,
	children,
	...data
}: {
	label: string;
	hidden?: boolean;
	children: ReactNode;
	"data-chart-table"?: boolean;
}) => (
	<div
		className="table-scroll"
		role="group"
		aria-label={label}
		tabIndex={0}
		hidden={hidden}
		{...data}
	>
		{children}
	</div>
);
