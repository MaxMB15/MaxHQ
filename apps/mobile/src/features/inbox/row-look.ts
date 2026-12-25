// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What the inbox's rows share: how tall one is, and its words.

import { StyleSheet } from "react-native";

import { color, size } from "../../theme";

/** A row's height, compact as the desktop sidebar's. It stays the full width, so it's easy to hit. */
export const ROW = 40;

export const rowLook = StyleSheet.create({
	text: { flex: 1, minWidth: 0, gap: 1 },
	title: { color: color.foregroundStrong, fontSize: size.body },
	meta: { color: color.mutedForeground, fontSize: size.meta },
	pressed: { backgroundColor: color.accent },
	count: { color: color.mutedForeground, fontSize: size.meta, fontWeight: "500" },
});
