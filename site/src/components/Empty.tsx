// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

/** What a chart or table shows when its data is missing: a plain line, never a made-up number. */
export const Empty = ({ title, note }: { title: string; note?: string }) => (
	<div className="empty">
		<span style={{ color: "#c9d0da" }}>{title}</span>
		{note ? <span className="small">{note}</span> : null}
	</div>
);
