// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A row of tabs drawn as the Mac switch's segments: Open and Closed on the
// Pulls screen, a PR's four parts, a task's requests and runs, and whether
// it runs once or repeats. Each is as wide as its word and they share the
// rest of the width. When the words don't fit, the row scrolls sideways,
// with the picked tab in view.

import { type ComponentRef, useCallback, useEffect, useRef } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import { color, radius, size, tint, TOUCH } from "../../theme";

/** How much of the tab before the picked one stays in view, to say there is one. */
const PEEK = 28;

export type Tab<T extends string> = { readonly value: T; readonly label: string };

export const Tabs = <T extends string>({
	tabs,
	value,
	onChange,
}: {
	tabs: readonly Tab<T>[];
	value: T;
	onChange: (value: T) => void;
}) => {
	const row = useRef<ComponentRef<typeof ScrollView>>(null);
	const starts = useRef<Partial<Record<T, number>>>({});
	const show = useCallback((tab: T, animated: boolean) => {
		const start = starts.current[tab];
		if (start !== undefined) row.current?.scrollTo({ x: Math.max(0, start - PEEK), animated });
	}, []);
	useEffect(() => show(value, true), [show, value]);
	return (
		<View accessibilityRole="tablist" style={styles.box}>
			<ScrollView
				ref={row}
				horizontal
				bounces={false}
				showsHorizontalScrollIndicator={false}
				keyboardShouldPersistTaps="handled"
				style={styles.scroll}
				contentContainerStyle={styles.row}
			>
				{tabs.map((tab) => {
					const on = tab.value === value;
					return (
						<Pressable
							key={tab.value}
							accessibilityRole="tab"
							accessibilityState={{ selected: on }}
							onLayout={({ nativeEvent: { layout } }) => {
								starts.current[tab.value] = layout.x;
								if (on) show(tab.value, false);
							}}
							onPress={() => onChange(tab.value)}
							style={({ pressed }) => [
								styles.segment,
								on && styles.on,
								pressed && !on && styles.pressed,
							]}
						>
							<Text style={[styles.label, on && styles.onLabel]} numberOfLines={1}>
								{tab.label}
							</Text>
						</Pressable>
					);
				})}
			</ScrollView>
		</View>
	);
};

const styles = StyleSheet.create({
	box: {
		overflow: "hidden",
		borderRadius: radius.md,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: color.input,
		backgroundColor: color.secondary,
	},
	scroll: { flexGrow: 0 },
	row: { flexGrow: 1, gap: 2, padding: 2 },
	segment: {
		flexGrow: 1,
		minHeight: TOUCH - 4,
		alignItems: "center",
		justifyContent: "center",
		paddingHorizontal: 10,
		borderRadius: radius.sm,
	},
	on: { backgroundColor: color.accent },
	pressed: { backgroundColor: tint(color.foreground, 0.04) },
	label: { color: color.mutedForeground, fontSize: size.small, fontWeight: "500" },
	onLabel: { color: color.foregroundStrong },
});
