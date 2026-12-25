// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { StyleSheet, Text } from "react-native";

import { color, font } from "../theme";

/** Text with `backticks` drawn as code, for inside a `Text`, as the desktop's card titles. */
export const CodeWords = ({ text }: { text: string }) =>
	text.split("`").map((part, i) =>
		i % 2 === 1 ? (
			// Parts of one fixed string, so their place is their identity.
			<Text key={i} style={styles.code}>
				{part}
			</Text>
		) : (
			part
		)
	);

const styles = StyleSheet.create({
	code: { fontFamily: font.mono, backgroundColor: color.secondary, fontWeight: "500" },
});
