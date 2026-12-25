// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A short word with a tone behind it, such as a PR's state or how a run went.

import { StyleSheet, Text, View } from "react-native";

import type { Tone } from "@maxhq/shared/tasks/format";

import { color, size, tint } from "../theme";

const TONE: Record<Tone, { readonly box: string; readonly text: string }> = {
	good: { box: tint(color.ready, 0.15), text: color.readyText },
	warn: { box: tint(color.busy, 0.15), text: color.busyText },
	bad: { box: tint(color.error, 0.15), text: color.errorText },
	info: { box: tint(color.primary, 0.15), text: color.primary },
	plain: { box: color.secondary, text: color.mutedForeground },
};

export const Badge = ({
	label,
	tone,
	small,
}: {
	label: string;
	tone: Tone;
	/** As tall as its word, for one beside a line of text. */
	small?: boolean;
}) => {
	const { box, text } = TONE[tone];
	return (
		<View
			style={[
				styles.badge,
				small ? styles.small : styles.tall,
				{ backgroundColor: small ? tint(text, 0.14) : box },
			]}
		>
			<Text numberOfLines={1} style={[styles.text, { color: text }]}>
				{label}
			</Text>
		</View>
	);
};

const styles = StyleSheet.create({
	badge: { paddingHorizontal: 6, flexShrink: 0 },
	tall: { minHeight: 20, justifyContent: "center", borderRadius: 5 },
	small: { paddingVertical: 1, borderRadius: 4 },
	text: { fontSize: size.pill, fontWeight: "600" },
});
