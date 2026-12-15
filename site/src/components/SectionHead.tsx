// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import type { ReactNode } from "react";

/**
 * A section's eyebrow, heading and lede, the same on every section of every
 * page. An icon, when there is one, sits in a tile beside the eyebrow.
 */
export const SectionHead = ({
	id,
	eyebrow,
	title,
	children,
	icon,
	size = "clamp(32px, 4.4vw, 54px)",
}: {
	id: string;
	eyebrow: string;
	title: string;
	children?: ReactNode;
	icon?: ReactNode;
	size?: string;
}) => (
	<div style={{ display: "flex", flexDirection: "column", gap: 14, maxWidth: 760 }}>
		{icon ? (
			<span className="eyebrow-row">
				<span className="icon-tile">{icon}</span>
				<span className="eyebrow">{eyebrow}</span>
			</span>
		) : (
			<span className="eyebrow">{eyebrow}</span>
		)}
		<h2 id={id} className="h" style={{ fontSize: size, lineHeight: 1.04 }}>
			{title}
		</h2>
		{children}
	</div>
);
