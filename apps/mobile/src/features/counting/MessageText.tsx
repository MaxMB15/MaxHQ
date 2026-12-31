// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The message counting sends, word for word, and the link to the page that
// says the rest.

import { Linking, StyleSheet, Text } from "react-native";

import { COUNTING_WORDS, PRIVACY_URL } from "@maxhq/shared/counting/counting";

import { color, font, radius, size } from "../../theme";
import { Button } from "../../ui/Button";

export const MessageText = ({ message }: { message: string }) => (
	<Text selectable style={styles.message}>
		{message}
	</Text>
);

export const PolicyLink = () => (
	<Button
		label={COUNTING_WORDS.policy}
		tone="link"
		small
		onPress={() => void Linking.openURL(PRIVACY_URL).catch(() => {})}
	/>
);

const styles = StyleSheet.create({
	message: {
		color: color.foreground,
		fontFamily: font.mono,
		fontSize: size.tiny,
		backgroundColor: color.subpanel,
		borderRadius: radius.sm,
		borderColor: color.border,
		borderWidth: StyleSheet.hairlineWidth,
		padding: 10,
	},
});
