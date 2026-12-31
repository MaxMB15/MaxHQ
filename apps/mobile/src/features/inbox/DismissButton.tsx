// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The small button at a card's top right that dismisses what it's about, or
// puts back a run you dismissed. The card's agent or run still waits.

import { Pressable, StyleSheet } from "react-native";

import { DISMISS_WORDS } from "@maxhq/shared/notices/dismiss";

import { color } from "../../theme";
import { Bell } from "../../ui/glyphs";
import { Close } from "../../ui/Icon";

export const DismissButton = ({
	dismissed = false,
	onPress,
}: {
	/** Whether it's dismissed already, so the button puts it back. */
	dismissed?: boolean;
	onPress: () => void;
}) => (
	<Pressable
		accessibilityRole="button"
		accessibilityLabel={dismissed ? DISMISS_WORDS.putBack : DISMISS_WORDS.dismiss}
		onPress={onPress}
		hitSlop={12}
		style={({ pressed }) => [styles.button, pressed && styles.pressed]}
	>
		{dismissed ? (
			<Bell size={14} strokeWidth={2} color={color.mutedForeground} />
		) : (
			<Close size={12} tint={color.mutedForeground} />
		)}
	</Pressable>
);

const styles = StyleSheet.create({
	button: {
		width: 24,
		height: 24,
		marginVertical: -4,
		marginRight: -4,
		alignItems: "center",
		justifyContent: "center",
		borderRadius: 12,
	},
	pressed: { backgroundColor: color.accent },
});
