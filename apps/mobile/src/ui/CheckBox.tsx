// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The small square a row's tick is drawn in. The row around it takes the
// tap and says whether it's checked.

import { StyleSheet, Text, View } from "react-native";

import { color } from "../theme";

export const CheckBox = ({ checked }: { checked: boolean }) => (
	<View style={[styles.box, checked && styles.ticked]}>
		{checked ? <Text style={styles.tick}>✓</Text> : null}
	</View>
);

const styles = StyleSheet.create({
	box: {
		width: 18,
		height: 18,
		borderRadius: 4,
		borderWidth: 1.5,
		borderColor: color.mutedForeground,
		alignItems: "center",
		justifyContent: "center",
	},
	ticked: { borderColor: color.primary, backgroundColor: color.primary },
	tick: { color: color.primaryForeground, fontSize: 12, fontWeight: "700" },
});
