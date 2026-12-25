// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The switch that waits for the agent's turn to end, as a pill over the
// messages that wait behind it, such as "Opus 5.6 after this turn", as the
// desktop shows it. A tap opens a page that makes the switch now or takes it
// back, which its cross does at once.

import { useI18n } from "@maxhq/shared/i18n";

import { Pressable, StyleSheet, Text, View } from "react-native";

import { CANCEL_SWITCH, switchLook } from "@maxhq/shared/agent-view/switching";
import type { Agent, SwitchAsk } from "@maxhq/shared/bindings";

import { useView } from "../../services";
import { color, radius, size, tint } from "../../theme";
import { showSheet } from "../../ui/choose";
import { X } from "../../ui/glyphs";
import { switchSheet } from "./more";

const HEIGHT = 30;

export const SwitchPill = ({ agent, onAsk }: { agent: Agent; onAsk: (ask: SwitchAsk) => void }) => {
	const { t } = useI18n();
	const view = useView((s) => s.view);
	const look = switchLook(view, agent);
	if (look === null) return null;
	const failed = look.failure !== null;
	return (
		<View style={styles.line}>
			<View style={[styles.pill, failed && styles.failed]} accessibilityLiveRegion="polite">
				<Pressable
					accessibilityRole="button"
					accessibilityHint={t("Switch now or take it back")}
					onPress={() => showSheet(switchSheet(look, onAsk))}
					hitSlop={8}
					style={({ pressed }) => [styles.words, pressed && styles.pressed]}
				>
					<Text style={[styles.text, failed && styles.failedText]} numberOfLines={1}>
						{look.text}
					</Text>
				</Pressable>
				<Pressable
					accessibilityRole="button"
					accessibilityLabel={CANCEL_SWITCH.label}
					onPress={() => onAsk(CANCEL_SWITCH.ask)}
					hitSlop={8}
					style={({ pressed }) => [styles.cross, pressed && styles.pressed]}
				>
					<X
						size={13}
						strokeWidth={2.4}
						color={failed ? color.errorText : color.mutedForeground}
					/>
				</Pressable>
			</View>
		</View>
	);
};

const styles = StyleSheet.create({
	line: { flexDirection: "row", justifyContent: "flex-end", paddingHorizontal: 4 },
	pill: {
		flexDirection: "row",
		alignItems: "stretch",
		maxWidth: "100%",
		height: HEIGHT,
		borderRadius: radius.md,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: color.input,
		backgroundColor: color.secondary,
		overflow: "hidden",
	},
	failed: { borderColor: color.errorText, backgroundColor: tint(color.error, 0.12) },
	words: { flexShrink: 1, justifyContent: "center", paddingLeft: 10, paddingRight: 6 },
	cross: { justifyContent: "center", paddingHorizontal: 10 },
	pressed: { opacity: 0.6 },
	text: { color: color.secondaryForeground, fontSize: size.meta },
	failedText: { color: color.errorText },
});
