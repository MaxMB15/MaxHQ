// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

/**
 * A command to type, on a line of its own. A long one wraps inside its box
 * rather than widen the page on a phone.
 */
export const Command = ({ children, label }: { children: string; label?: string }) => (
	<div className="cmd">
		{label ? <span className="cmd-label">{label}</span> : null}
		<code className="mono">{children}</code>
	</div>
);
