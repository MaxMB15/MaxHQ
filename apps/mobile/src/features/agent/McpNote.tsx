// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// At the end of the feed, over the composer, one line while an MCP server of
// the agent failed or needs a sign-in, where the desktop shows a card. A tap
// opens the list with why and what helps, and Dismiss puts it away on every
// device, for every agent on the login, until the server connects.

import { useI18n } from "@maxhq/shared/i18n";

import { Pressable, StyleSheet, Text, View } from "react-native";

import { mcpCard } from "@maxhq/shared/agent-view/mcp";
import type { Agent } from "@maxhq/shared/bindings";
import { useAction } from "@maxhq/shared/lib/use-action";

import { useServices, useSteadyView } from "../../services";
import { color, radius, size, TOUCH } from "../../theme";
import { Button } from "../../ui/Button";
import { Chevron } from "../../ui/Icon";
import { CircleAlert } from "../../ui/glyphs";

export const McpNote = ({ agent, onOpen }: { agent: Agent; onOpen: () => void }) => {
	const { t } = useI18n();
	const { source } = useServices();
	const card = mcpCard(useSteadyView(), agent);
	const { busy, note, run } = useAction();
	if (!card) return null;
	return (
		<View style={styles.bar}>
			<View style={styles.strip}>
				<Pressable
					accessibilityRole="link"
					onPress={onOpen}
					style={({ pressed }) => [styles.words, pressed && styles.pressed]}
				>
					<CircleAlert size={13} strokeWidth={2.2} color={color.busyText} />
					<Text numberOfLines={2} style={styles.text}>
						{card.title}
					</Text>
					<Chevron dir="right" size={11} />
				</Pressable>
				<Button
					label={t("Dismiss")}
					small
					disabled={busy}
					onPress={() => void run(null, () => source.dismissMcp(agent.id))}
				/>
			</View>
			{note?.error ? (
				<Text accessibilityRole="alert" style={styles.failure}>
					{note.text}
				</Text>
			) : null}
		</View>
	);
};

const styles = StyleSheet.create({
	bar: { backgroundColor: color.background, paddingHorizontal: 10, paddingTop: 8, gap: 4 },
	strip: {
		flexDirection: "row",
		alignItems: "center",
		gap: 8,
		paddingLeft: 12,
		paddingRight: 6,
		borderRadius: radius.lg,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: color.input,
		backgroundColor: color.card,
	},
	words: { flex: 1, minHeight: TOUCH, flexDirection: "row", alignItems: "center", gap: 8 },
	pressed: { opacity: 0.7 },
	text: { flexShrink: 1, color: color.secondaryForeground, fontSize: size.meta, lineHeight: 17 },
	failure: { color: color.errorText, fontSize: size.meta, paddingHorizontal: 4 },
});
