// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Who uses a device's memory, in its Memory card: "Agents use X of Y" with
// how short of memory it is, the stacked bar with a mark where the agent
// cap sits, its legend, and the agents that use the most.

import { useI18n } from "@maxhq/shared/i18n";

import { StyleSheet, Text, View } from "react-native";

import { color, font, size } from "../../theme";
import { Pill } from "../../ui/Pill";
import { CardBody } from "../devices/section";
import type { MemoryPanel } from "./memory-limits";

export const MemoryUse = ({ panel }: { panel: MemoryPanel }) => {
	const { t } = useI18n();
	const { bar } = panel;
	return (
		<CardBody>
			<View style={styles.head}>
				<Text style={styles.summary}>{bar.summary}</Text>
				<Pill label={panel.pressure.text} tone={panel.pressure.tone} />
			</View>
			<View
				style={styles.bar}
				accessibilityRole="image"
				accessibilityLabel={[
					t("Memory"),
					...bar.segments.map(
						(segment) => `${segment.label}: ${percentOf(segment.share)}`
					),
				].join(", ")}
			>
				{bar.segments.map((segment, index) => (
					<View
						key={panel.legend[index]?.key ?? index}
						style={{
							width: `${segment.share * 100}%`,
							backgroundColor: panel.colors[index],
						}}
					/>
				))}
				{bar.cap ? (
					<View style={[styles.cap, { left: `${bar.cap.share * 100}%` }]} />
				) : null}
			</View>
			<View style={styles.legend} importantForAccessibility="no-hide-descendants">
				{panel.legend.map((item) => (
					<View key={item.key} style={styles.legendItem}>
						<View style={[styles.swatch, { backgroundColor: item.color }]} />
						<Text style={styles.legendText} numberOfLines={1}>
							{item.label}
						</Text>
					</View>
				))}
			</View>
			{panel.top.map((agent) => (
				<View key={agent.key} style={styles.top}>
					<View style={styles.topText}>
						<Text style={styles.topTitle} numberOfLines={1}>
							{agent.title}
						</Text>
						<Text
							style={[styles.topNote, agent.growing && styles.growing]}
							numberOfLines={1}
						>
							{agent.note}
						</Text>
					</View>
					<Text style={styles.topSize}>{agent.memory}</Text>
				</View>
			))}
			{panel.caps ? <Text style={styles.warn}>{panel.caps}</Text> : null}
		</CardBody>
	);
};

const percentOf = (share: number): string => `${Math.round(share * 100)}%`;

const styles = StyleSheet.create({
	head: {
		flexDirection: "row",
		alignItems: "center",
		justifyContent: "space-between",
		gap: 8,
		flexWrap: "wrap",
	},
	summary: { color: color.foreground, fontSize: size.small, fontVariant: ["tabular-nums"] },
	bar: {
		flexDirection: "row",
		height: 12,
		borderRadius: 3,
		overflow: "hidden",
		backgroundColor: color.track,
	},
	cap: {
		position: "absolute",
		top: 0,
		bottom: 0,
		width: 2,
		marginLeft: -1,
		backgroundColor: color.foregroundStrong,
	},
	legend: { flexDirection: "row", flexWrap: "wrap", columnGap: 12, rowGap: 4 },
	legendItem: { flexDirection: "row", alignItems: "center", gap: 5, maxWidth: "100%" },
	swatch: { width: 9, height: 9, borderRadius: 2 },
	legendText: { color: color.mutedForeground, fontSize: size.pill, flexShrink: 1 },
	top: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 32 },
	topText: { flex: 1, gap: 1 },
	topTitle: { color: color.foreground, fontSize: size.small },
	topNote: { color: color.mutedForeground, fontSize: size.pill },
	growing: { color: color.busyText },
	topSize: {
		color: color.foreground,
		fontSize: size.meta,
		fontFamily: font.mono,
		fontVariant: ["tabular-nums"],
	},
	warn: { color: color.busyText, fontSize: size.meta },
});
