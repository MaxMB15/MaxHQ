// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The cards over an agent's composer, such as the one with Resume: a title,
// what happened, why the last try failed, and what you can do about it.

import type { ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";

import { color, radius, size } from "../theme";

/** The strip over the composer that holds the cards. */
export const BannerBar = ({ children }: { children: ReactNode }) => (
	<View style={styles.bar}>{children}</View>
);

/** A line of a card's text. */
export const BannerText = ({ live, children }: { live?: boolean; children: ReactNode }) => (
	<Text style={styles.text} accessibilityLiveRegion={live ? "polite" : undefined}>
		{children}
	</Text>
);

export const BannerCard = ({
	label,
	title,
	body,
	live,
	children,
	failure,
	actions,
	foot,
}: {
	/** What VoiceOver calls the card. */
	label: string;
	title: string;
	body?: ReactNode;
	/** Whether VoiceOver reads the body again as it changes. */
	live?: boolean;
	/** What sits between the text and the buttons, such as a progress bar. */
	children?: ReactNode;
	/** Why the last try failed. */
	failure?: string | null;
	/** Buttons in a row at the end. */
	actions?: ReactNode;
	/** What sits under all of it, such as a button as wide as the card. */
	foot?: ReactNode;
}) => (
	<View style={styles.box} accessibilityLabel={label}>
		<Text style={styles.title}>{title}</Text>
		{body !== undefined ? <BannerText live={live}>{body}</BannerText> : null}
		{children}
		{failure ? (
			<Text style={styles.failed} accessibilityRole="alert">
				{failure}
			</Text>
		) : null}
		{actions ? <View style={styles.actions}>{actions}</View> : null}
		{foot}
	</View>
);

const styles = StyleSheet.create({
	bar: { backgroundColor: color.background, paddingHorizontal: 10, paddingVertical: 8, gap: 8 },
	box: {
		borderColor: color.input,
		borderWidth: StyleSheet.hairlineWidth,
		borderRadius: radius.lg,
		backgroundColor: color.card,
		padding: 12,
		gap: 6,
	},
	title: { color: color.foregroundStrong, fontSize: size.small, fontWeight: "600" },
	text: { color: color.mutedForeground, fontSize: size.meta, lineHeight: 17 },
	failed: { color: color.errorText, fontSize: size.meta },
	actions: { flexDirection: "row", justifyContent: "flex-end", gap: 8 },
});
