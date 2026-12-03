// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The agent pills in a message, each with the level it goes at, above the
// words. A tap switches one between Read and Control, as levels.ts tells,
// and a line under them says why any stay at Read.

import { t, useI18n } from "@maxhq/shared/i18n";

import { Pressable, StyleSheet, Text, View } from "react-native";

import { levelLabel } from "@maxhq/shared/agent-access/reach-lines";

import { color, size, tint } from "../../theme";
import { NeedsSwitch } from "../phone/everything";
import type { PillLevel } from "./levels";

export const PillLevels = ({
	levels,
	lines,
	disabled,
	onToggle,
}: {
	levels: readonly PillLevel[];
	/** Why pills stay at Read, from `readOnlyLines`. */
	lines: readonly string[];
	disabled: boolean;
	onToggle: (index: number) => void;
}) => {
	useI18n();
	const shown = levels.filter((each) => each.readOnly !== "self");
	if (shown.length === 0) return null;
	const phone = shown.some((each) => each.readOnly === "phone");
	return (
		<View style={styles.wrap}>
			<View style={styles.row}>
				{shown.map((each) => {
					const off = disabled || each.readOnly !== null;
					const control = each.level === "control";
					return (
						<Pressable
							key={each.index}
							accessibilityRole="button"
							accessibilityLabel={`${each.pill.title}, ${levelLabel(each.level)}`}
							accessibilityHint={
								each.readOnly === null
									? t("Switches the pill between Read and Control")
									: undefined
							}
							accessibilityState={{ disabled: off }}
							disabled={off}
							onPress={() => onToggle(each.index)}
							style={({ pressed }) => [
								styles.chip,
								control && styles.control,
								pressed && styles.pressed,
							]}
						>
							<Text style={styles.name} numberOfLines={1}>
								{each.pill.title}
							</Text>
							<Text style={[styles.level, control && styles.controlText]}>
								{levelLabel(each.level)}
							</Text>
						</Pressable>
					);
				})}
			</View>
			{lines.map((line) => (
				<Text key={line} style={styles.hint}>
					{line}
				</Text>
			))}
			{phone ? <NeedsSwitch /> : null}
		</View>
	);
};

const styles = StyleSheet.create({
	wrap: { gap: 4 },
	row: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
	chip: {
		flexDirection: "row",
		alignItems: "center",
		gap: 6,
		maxWidth: "100%",
		minHeight: 28,
		paddingHorizontal: 10,
		borderRadius: 14,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: color.input,
		backgroundColor: tint(color.primary, 0.1),
	},
	control: { borderColor: color.connecting, backgroundColor: tint(color.connecting, 0.14) },
	pressed: { opacity: 0.7 },
	name: { flexShrink: 1, color: color.foreground, fontSize: size.meta },
	level: { color: color.primary, fontSize: size.meta, fontWeight: "600" },
	controlText: { color: color.connectingText },
	hint: { color: color.mutedForeground, fontSize: size.tiny },
});
