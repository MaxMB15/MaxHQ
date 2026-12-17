// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A small tinted label, as the desktop's Input pill and route chips.

import { StyleSheet, Text, View } from "react-native";

import { color, font, size, tint } from "../theme";

const TONE = {
	ready: { box: tint(color.ready, 0.16), border: "transparent", text: color.readyText },
	primary: {
		box: tint(color.primary, 0.14),
		border: tint(color.primary, 0.35),
		text: color.terminal,
	},
	plain: { box: color.secondary, border: color.input, text: color.mutedForeground },
	warn: { box: tint(color.busy, 0.16), border: "transparent", text: color.busyText },
	error: { box: tint(color.error, 0.16), border: "transparent", text: color.errorText },
} as const;

export const Pill = ({
	label,
	tone = "plain",
	accent,
	mono,
	note,
}: {
	label: string;
	tone?: keyof typeof TONE;
	/**
	 * A color of your own in place of the tone's, with the tone its words
	 * take on a tint of it, as for a prompt's color from Settings.
	 */
	accent?: { readonly accent: string; readonly text: string };
	/** For a route or a path. */
	mono?: boolean;
	/** A word after it in the body font, such as "in use". */
	note?: string;
}) => {
	const look = accent
		? { box: tint(accent.accent, 0.16), border: "transparent", text: accent.text }
		: TONE[tone];
	return (
		<View style={[styles.pill, { backgroundColor: look.box, borderColor: look.border }]}>
			<Text
				numberOfLines={1}
				style={[styles.label, { color: look.text }, mono ? styles.mono : styles.strong]}
			>
				{label}
			</Text>
			{note ? <Text style={styles.note}>{note}</Text> : null}
		</View>
	);
};

const styles = StyleSheet.create({
	pill: {
		flexDirection: "row",
		alignItems: "center",
		gap: 5,
		minHeight: 18,
		paddingHorizontal: 6,
		borderRadius: 4,
		borderWidth: StyleSheet.hairlineWidth,
		flexShrink: 1,
	},
	label: { fontSize: size.pill, flexShrink: 1 },
	strong: { fontWeight: "600" },
	mono: { fontFamily: font.mono, paddingVertical: 4 },
	note: { fontSize: size.pill, color: color.primary },
});
