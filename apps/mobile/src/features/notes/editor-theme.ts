// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The note editor's look, in the app's colors and at the size a note reads
// at, so a note looks the same while you edit it as after. The phone is dark
// only, so one set of colors does.

import type { QuietmarkTheme } from "@quietmark/react-native";

import { color, size, tint } from "../../theme";

export const noteEditorTheme: QuietmarkTheme = {
	baseFontSize: size.body,
	text: color.foreground,
	syntax: color.mutedForeground,
	secondaryText: color.mutedForeground,
	placeholder: color.subtleForeground,
	link: color.primary,
	accent: color.primary,
	codeBackground: color.subpanel,
	inlineCodeBackground: color.secondary,
	quoteBar: color.track,
	rule: color.rowDivider,
	tableGrid: color.border,
	tableHeaderBackground: color.subpanel,
	cardBackground: color.card,
	cardBorder: color.border,
	highlight: tint(color.busy, 0.3),
	calloutTints: {
		note: color.primary,
		tip: color.ready,
		important: color.linked,
		warning: color.busy,
		caution: color.error,
	},
};
