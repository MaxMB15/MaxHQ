// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Android's choice sheet, which `choose` opens: every choice in a sheet from
// the bottom, styled like the app's other sheets, a red one for what throws
// something away and a dimmed one that can't be picked, then Cancel. A long
// list scrolls. Back or a tap above it closes it. The iPhone shows the
// system's own sheet, so this draws nothing there. Mount it once.

import { useI18n } from "@maxhq/shared/i18n";

import {
	Modal,
	Pressable,
	ScrollView,
	StyleSheet,
	Text,
	useWindowDimensions,
	View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useStore } from "zustand";

import { color, radius, size, TOUCH } from "../theme";
import { asking, dismiss, pickAt } from "./choose-sheet";

/** The choice sheet, while `choose` has one open. */
export const ChooseSheet = () => {
	const { t } = useI18n();
	const sheet = useStore(asking, (s) => s.sheet);
	const insets = useSafeAreaInsets();
	const { height } = useWindowDimensions();
	if (!sheet) return null;
	return (
		<Modal
			visible
			transparent
			animationType="slide"
			statusBarTranslucent
			navigationBarTranslucent
			onRequestClose={dismiss}
		>
			<View style={styles.scrim}>
				<Pressable accessible={false} style={styles.away} onPress={dismiss} />
				<View
					accessibilityViewIsModal
					style={[styles.sheet, { paddingBottom: insets.bottom + 8 }]}
				>
					<View style={styles.head}>
						<Text accessibilityRole="header" style={styles.title}>
							{sheet.title}
						</Text>
						{sheet.message ? <Text style={styles.message}>{sheet.message}</Text> : null}
					</View>
					<ScrollView style={{ maxHeight: height * 0.6 }} bounces={false}>
						{sheet.choices.map((choice, index) => (
							<Pressable
								// The list is fixed while the sheet shows, so its place is its key.
								key={index}
								accessibilityRole="button"
								accessibilityState={{ disabled: Boolean(choice.disabled) }}
								disabled={choice.disabled}
								onPress={() => pickAt(index)}
								style={({ pressed }) => [
									styles.row,
									pressed && styles.pressed,
									choice.disabled && styles.off,
								]}
							>
								<Text
									style={[styles.label, choice.destructive && styles.destructive]}
									numberOfLines={2}
								>
									{choice.label}
								</Text>
							</Pressable>
						))}
					</ScrollView>
					<Pressable
						accessibilityRole="button"
						onPress={dismiss}
						style={({ pressed }) => [
							styles.row,
							styles.cancel,
							pressed && styles.pressed,
						]}
					>
						<Text style={styles.cancelLabel}>{t("Cancel")}</Text>
					</Pressable>
				</View>
			</View>
		</Modal>
	);
};

const styles = StyleSheet.create({
	scrim: { flex: 1, justifyContent: "flex-end", backgroundColor: "rgba(0, 0, 0, 0.55)" },
	away: { flex: 1 },
	sheet: {
		paddingTop: 16,
		paddingHorizontal: 8,
		borderTopLeftRadius: radius.lg,
		borderTopRightRadius: radius.lg,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: color.border,
		backgroundColor: color.card,
	},
	head: { gap: 4, paddingHorizontal: 8, paddingBottom: 8 },
	title: { color: color.foregroundStrong, fontSize: size.heading, fontWeight: "600" },
	message: { color: color.mutedForeground, fontSize: size.small, lineHeight: 19 },
	row: {
		minHeight: TOUCH + 4,
		justifyContent: "center",
		paddingHorizontal: 8,
		borderRadius: radius.md,
	},
	pressed: { backgroundColor: color.accent },
	off: { opacity: 0.4 },
	label: { color: color.foreground, fontSize: size.body },
	destructive: { color: color.destructive },
	cancel: {
		marginTop: 4,
		borderTopWidth: StyleSheet.hairlineWidth,
		borderTopColor: color.border,
		borderRadius: 0,
	},
	cancelLabel: { color: color.foregroundStrong, fontSize: size.body, fontWeight: "600" },
});
