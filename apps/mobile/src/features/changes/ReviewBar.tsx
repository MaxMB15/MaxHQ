// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The bar under a changed file's diff, to go through the files one after
// the other: which one this is, the arrows to the ones before and after it,
// and your mark that you've viewed it.

import { useI18n } from "@maxhq/shared/i18n";

import * as Haptics from "expo-haptics";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useStore } from "zustand";

import type { AgentId, ChangedFile, ChangesOf } from "@maxhq/shared/bindings";
import { isViewed, viewedOf } from "@maxhq/shared/changes/viewed";

import { color, radius, size, TOUCH } from "../../theme";
import { CheckBox } from "../../ui/CheckBox";
import { IconButton } from "../../ui/Header";
import { Chevron } from "../../ui/Icon";
import { changesViewed } from "./kept";

export const ReviewBar = ({
	agent,
	files,
	file,
	of,
	over,
	onShow,
}: {
	agent: AgentId;
	/** The changed files, in the list's order. */
	files: readonly ChangedFile[];
	/** The one of them that shows. */
	file: ChangedFile;
	/** The comparison they come from, which a mark holds for. */
	of: ChangesOf;
	/** Whether another bar sits under this one, clear of the home indicator. */
	over: boolean;
	/** Opens a file's diff. */
	onShow: (path: string) => void;
}) => {
	const { t } = useI18n();
	const insets = useSafeAreaInsets();
	const viewed = useStore(changesViewed.store, (s) => isViewed(viewedOf(s, agent), file, of));
	const at = files.indexOf(file);
	const before = files[at - 1];
	const after = files[at + 1];
	return (
		<View style={[styles.bar, { paddingBottom: over ? 0 : insets.bottom }]}>
			<View style={styles.row}>
				<IconButton
					label={t("Previous file")}
					disabled={!before}
					onPress={() => before && onShow(before.path)}
				>
					<Chevron dir="left" size={18} tint={color.secondaryForeground} />
				</IconButton>
				<Text accessibilityLiveRegion="polite" style={styles.at}>
					{t("{{at, number}} of {{total, number}}", { at: at + 1, total: files.length })}
				</Text>
				<IconButton
					label={t("Next file")}
					disabled={!after}
					onPress={() => after && onShow(after.path)}
				>
					<Chevron dir="right" size={18} tint={color.secondaryForeground} />
				</IconButton>
				<Pressable
					accessibilityRole="checkbox"
					accessibilityState={{ checked: viewed }}
					onPress={() => {
						void Haptics.selectionAsync();
						changesViewed.mark(agent, [file], of, !viewed);
					}}
					style={({ pressed }) => [styles.viewed, pressed && styles.pressed]}
				>
					<CheckBox checked={viewed} />
					<Text style={styles.label}>{t("Viewed")}</Text>
				</Pressable>
			</View>
		</View>
	);
};

const styles = StyleSheet.create({
	bar: {
		borderTopColor: color.border,
		borderTopWidth: StyleSheet.hairlineWidth,
		backgroundColor: color.background,
	},
	row: { minHeight: 48, flexDirection: "row", alignItems: "center", paddingHorizontal: 4 },
	// As wide for "9 of 12" as for "10 of 12", so the arrows stay under your finger.
	at: {
		minWidth: 72,
		textAlign: "center",
		color: color.foreground,
		fontSize: size.small,
		fontVariant: ["tabular-nums"],
	},
	viewed: {
		minHeight: TOUCH,
		marginLeft: "auto",
		flexDirection: "row",
		alignItems: "center",
		gap: 8,
		paddingHorizontal: 12,
		borderRadius: radius.md,
	},
	pressed: { backgroundColor: color.accent },
	label: { color: color.foreground, fontSize: size.small, fontWeight: "500" },
});
