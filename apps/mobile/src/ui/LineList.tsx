// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Lines to read before you agree to what they do, such as a repository's
// own git settings: each in full, as it is, in a box of its own.

import { StyleSheet, Text, View } from "react-native";

import { color, font, radius, size } from "../theme";

export const LineList = ({ label, items }: { label: string; items: readonly string[] }) => (
	<View accessibilityLabel={label} style={styles.list}>
		{items.map((item) => (
			<Text key={item} selectable style={styles.item}>
				{item}
			</Text>
		))}
	</View>
);

const styles = StyleSheet.create({
	list: {
		alignSelf: "stretch",
		gap: 6,
		paddingHorizontal: 10,
		paddingVertical: 8,
		borderRadius: radius.sm,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: color.track,
		backgroundColor: color.subpanel,
	},
	item: { color: color.foreground, fontFamily: font.mono, fontSize: size.meta },
});
