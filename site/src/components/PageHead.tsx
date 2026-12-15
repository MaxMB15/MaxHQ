// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import type { ReactNode } from "react";

/** The top of a page under the home page: its eyebrow, its one heading and a lede. */
export const PageHead = ({
	eyebrow,
	title,
	children,
}: {
	eyebrow: string;
	title: string;
	children?: ReactNode;
}) => (
	<div className="page-head">
		<span className="eyebrow">{eyebrow}</span>
		<h1 className="h page-title">{title}</h1>
		{children}
	</div>
);
