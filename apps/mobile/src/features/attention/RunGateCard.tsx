// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A run that waits for your review, as a card at the top of the inbox: a
// release held at its signing step, say. It lays out what the Mac's card
// does, the run, its tag or branch and commit, the environment, the jobs
// that wait and how long, and opens the run on GitHub, where you review it
// for now. A push about it opens the inbox here and marks this card for a
// moment.

import { useI18n } from "@maxhq/shared/i18n";

import { Linking, StyleSheet, Text, View } from "react-native";

import type { RunGate } from "@maxhq/shared/bindings";
import { reviewOnForgeLabel, runGateCard } from "@maxhq/shared/run-gates/gates";
import { formatSpanShort } from "@maxhq/shared/status/format";
import type { ViewState } from "@maxhq/shared/view/replica";

import { color, radius, size, tint } from "../../theme";
import { Button } from "../../ui/Button";
import { ExternalLink, UserCheck } from "../../ui/glyphs";
import { gateFacts, gateWhere } from "./run-gate";

export const RunGateCard = ({
	gate,
	view,
	now,
	marked = false,
}: {
	gate: RunGate;
	view: ViewState;
	now: number;
	/** Whether a push just opened it, which marks it for a moment. */
	marked?: boolean;
}) => {
	const { t } = useI18n();
	const card = runGateCard(view, gate, now);
	const facts = gateFacts(card);
	return (
		<View
			style={[styles.card, marked && styles.marked]}
			accessibilityLabel={t("Run waiting for your review: {{title}}", { title: card.title })}
		>
			<View style={styles.head}>
				<UserCheck size={16} strokeWidth={2} color={color.primary} />
				<Text style={styles.title} numberOfLines={2}>
					{card.title}
				</Text>
				<Text style={styles.since}>{formatSpanShort(Math.max(0, now - card.since))}</Text>
			</View>
			<Text style={styles.where} numberOfLines={2}>
				{gateWhere(card)}
			</Text>
			<View style={styles.facts}>
				{facts.map((fact) => (
					<View key={fact.label} style={styles.fact}>
						<Text style={styles.label}>{fact.label}</Text>
						<Text style={styles.value} numberOfLines={2}>
							{fact.value}
						</Text>
					</View>
				))}
			</View>
			{card.note ? <Text style={styles.note}>{card.note}</Text> : null}
			<Text style={styles.found}>
				{t("Found by {{device}}", { device: card.deviceName })}
			</Text>
			{/* Part 2 puts Reject and Approve beside this button. */}
			<View style={styles.buttons}>
				<Button
					label={reviewOnForgeLabel()}
					small
					icon={<ExternalLink size={14} strokeWidth={2} color={color.foreground} />}
					hint={t("Opens the run on GitHub, where you approve or reject it")}
					onPress={() => {
						Linking.openURL(card.url).catch(() => {});
					}}
				/>
			</View>
		</View>
	);
};

const styles = StyleSheet.create({
	card: {
		gap: 8,
		marginBottom: 12,
		padding: 10,
		borderRadius: radius.md,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: tint(color.primary, 0.45),
		backgroundColor: color.card,
	},
	marked: {
		borderWidth: 2,
		borderColor: color.primary,
		backgroundColor: tint(color.primary, 0.08),
	},
	head: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
	title: {
		flex: 1,
		minWidth: 0,
		color: color.foregroundStrong,
		fontSize: size.body,
		fontWeight: "600",
	},
	since: { color: color.mutedForeground, fontSize: size.tiny },
	where: { color: color.secondaryForeground, fontSize: size.meta },
	facts: { gap: 4 },
	fact: { flexDirection: "row", gap: 8 },
	label: { width: 96, color: color.mutedForeground, fontSize: size.meta },
	value: { flex: 1, minWidth: 0, color: color.foreground, fontSize: size.meta },
	note: { color: color.connectingText, fontSize: size.meta },
	found: { color: color.mutedForeground, fontSize: size.tiny },
	buttons: { flexDirection: "row", gap: 8 },
});
