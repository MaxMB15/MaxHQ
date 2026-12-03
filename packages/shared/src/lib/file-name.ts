// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Text made fit to name a file on any system the apps run on.

/** Characters a file name can't hold on one system or another. */
export const NOT_IN_NAMES = /[\p{Cc}/\\:*?"<>|]+/gu;

/**
 * `text` as a file name, cut to `longest` characters: a character a name
 * can't hold becomes a space, and a leading dot, which would hide the file,
 * goes. Empty when nothing is left.
 */
export const fileNameText = (text: string, longest: number): string =>
	[
		...text
			.replace(NOT_IN_NAMES, " ")
			.replace(/\s+/g, " ")
			.replace(/^[.\s]+/, ""),
	]
		.slice(0, longest)
		.join("")
		.trim();
