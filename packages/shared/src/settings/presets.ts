// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The choices of a setting that is a number: the presets Settings offers,
// with the value set now among them, so one typed or set elsewhere shows.

import type { Option } from "../new-agent/spec";

/**
 * The options from `offered` with `current` among them, lowest first. 0,
 * which mostly means never, off or no limit, comes first only where
 * `offered` has it first, and last everywhere else.
 */
export const presetOptions = (
	offered: readonly number[],
	current: number,
	text: (value: number) => string
): Option[] => {
	const zero = offered[0] === 0 ? -1 : Infinity;
	const rank = (value: number) => (value === 0 ? zero : value);
	return (offered.includes(current) ? [...offered] : [...offered, current])
		.sort((a, b) => rank(a) - rank(b))
		.map((value) => ({ value: String(value), label: text(value) }));
};
