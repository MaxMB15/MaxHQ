// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The confirm a message with a Control pill shows in the box before it
// goes: who gets control of whom, what that risks, where each target runs,
// a loop when a target already controls the sender, and how long control
// lasts, until you take it back unless you pick the end of the reply.

import { t, useI18n } from "@maxhq/shared/i18n";

import { StyleSheet, Text, View } from "react-native";

import { controlRisk } from "@maxhq/shared/agent-access/control";
import { type ControlAsk, loopLine } from "@maxhq/shared/agent-access/pill-level";
import type { ControlUntil } from "@maxhq/shared/bindings";
import { listInWords } from "@maxhq/shared/status/format";

import { color, size, tint } from "../../theme";
import { Button } from "../../ui/Button";
import { factsLine } from "./levels";

const UNTIL: readonly { readonly until: ControlUntil; readonly label: () => string }[] = [
	{ until: "revoked", label: () => t("Until taken back") },
	{ until: "reply_ends", label: () => t("Until this reply ends") },
];

export const ControlConfirm = ({
	holder,
	asks,
	until,
	onUntil,
	onAllow,
	onCancel,
}: {
	/** The agent the message goes to. */
	holder: string;
	asks: readonly ControlAsk[];
	until: ControlUntil;
	onUntil: (until: ControlUntil) => void;
	onAllow: () => void;
	onCancel: () => void;
}) => {
	useI18n();
	return (
		<View style={styles.box} accessibilityRole="alert">
			<Text style={styles.title}>
				{t("Let {{holder}} control {{targets}}?", {
					holder,
					targets: listInWords(asks.map((ask) => ask.title)),
				})}
			</Text>
			{asks.map((ask) => {
				const facts = factsLine(ask.facts, holder);
				return (
					<View key={ask.ref.agent} style={styles.ask}>
						<Text style={styles.line}>{controlRisk(holder, ask.title)}</Text>
						{facts ? <Text style={styles.facts}>{facts}</Text> : null}
						{ask.loop ? (
							<Text style={styles.loop}>{loopLine(ask.title, holder)}</Text>
						) : null}
					</View>
				);
			})}
			<Text style={styles.label}>{t("Lasts")}</Text>
			<View style={styles.row}>
				{UNTIL.map((each) => (
					<Button
						key={each.until}
						label={each.label()}
						small
						tone={until === each.until ? "primary" : "secondary"}
						onPress={() => onUntil(each.until)}
					/>
				))}
			</View>
			<View style={styles.row}>
				<Button label={t("Allow and send")} small tone="primary" onPress={onAllow} />
				<Button label={t("Keep editing")} small onPress={onCancel} />
			</View>
		</View>
	);
};

const styles = StyleSheet.create({
	box: {
		borderColor: color.connecting,
		borderWidth: StyleSheet.hairlineWidth,
		borderRadius: 10,
		backgroundColor: tint(color.connecting, 0.08),
		padding: 12,
		gap: 6,
	},
	title: { color: color.foregroundStrong, fontSize: size.body, fontWeight: "600" },
	ask: { gap: 2 },
	line: { color: color.foreground, fontSize: size.small },
	facts: { color: color.mutedForeground, fontSize: size.meta },
	loop: { color: color.connectingText, fontSize: size.meta },
	label: { color: color.mutedForeground, fontSize: size.meta, marginTop: 4 },
	row: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
});
