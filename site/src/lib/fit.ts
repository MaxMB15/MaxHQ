// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import type { CSSProperties } from "react";

/**
 * The style for a big number in a `.stat` tile: `size` at most, smaller when
 * the text is too long for the tile, so "10,400+" fits as well as "7".
 */
export const fit = (text: string, size: string): CSSProperties =>
	({ "--len": Math.max(text.length, 3), "--size": size }) as CSSProperties;
