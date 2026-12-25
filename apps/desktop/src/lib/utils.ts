// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { type ClassValue, clsx } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

// The app's own sizes from globals.css. Without their names here, a text size
// would read as a text color and drop the color beside it.
const twMerge = extendTailwindMerge({
	extend: {
		theme: {
			text: ["title", "control", "control-md", "control-sm", "detail"],
			radius: ["chip", "control", "panel", "dialog"],
			container: ["menu-sm", "menu-md", "menu-lg", "menu-xl"],
			spacing: ["icon", "control-sm", "control-md", "control-lg"],
		},
	},
});

/** Joins class names, and lets a later Tailwind class override an earlier one. */
export const cn = (...inputs: ClassValue[]) => twMerge(clsx(inputs));
