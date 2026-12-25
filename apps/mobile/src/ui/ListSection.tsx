// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A titled list on a card, as an agent's ports, processes and limits show,
// and the row its lines are made of.

import type { ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";

import { color, radius, size } from "../theme";

/** A list on a card, with its title over it. */
export const ListSection = ({ title, children }: { title?: string; children: ReactNode }) => (
	<View>
		{title ? (
			<Text accessibilityRole="header" style={styles.title}>
				{title}
			</Text>
		) : null}
		<View style={styles.card}>{children}</View>
	</View>
);

/** One row: a line with its buttons at the end, and what goes under it. */
export const ListRow = ({
	first,
	inset,
	line,
	children,
}: {
	/** Whether it's the card's first row, which has no rule over it. */
	first: boolean;
	/** How far in it sits, for one that belongs to the row above. */
	inset?: number;
	line: ReactNode;
	children?: ReactNode;
}) => (
	<View
		style={[styles.row, inset !== undefined && { paddingLeft: inset }, !first && styles.rule]}
	>
		<View style={styles.line}>{line}</View>
		{children}
	</View>
);

const styles = StyleSheet.create({
	title: {
		height: 30,
		lineHeight: 30,
		color: color.mutedForeground,
		fontSize: size.tiny,
		fontWeight: "600",
		paddingHorizontal: 4,
	},
	card: {
		borderRadius: radius.lg,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: color.track,
		backgroundColor: color.card,
		overflow: "hidden",
	},
	row: {
		minHeight: 40,
		justifyContent: "center",
		paddingVertical: 6,
		paddingRight: 12,
		paddingLeft: 14,
		gap: 3,
	},
	line: { flexDirection: "row", alignItems: "center", gap: 8 },
	rule: { borderTopColor: color.border, borderTopWidth: StyleSheet.hairlineWidth },
});
