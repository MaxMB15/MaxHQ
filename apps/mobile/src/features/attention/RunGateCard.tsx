// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A run that waits for your review, as a card at the top of the inbox: a
// release held at its signing step, say. It lays out what the Mac's card
// does, the run, its tag or branch and commit, the environment, the jobs
// that wait and how long, a link that opens the run on its forge, and
// Approve and Reject where the watching device answers as you; on GitLab a
// manual job is run or left instead. Each opens a sheet that names what it
// does and takes an optional comment where the forge keeps one. Reject
// works from any paired phone; Approve only where the Mac lets this phone do
// everything on the watching device and that device's settings let phones
// approve, and a line says which is missing. A push about it opens the
// inbox here and marks this card for a moment.

import { useI18n } from "@maxhq/shared/i18n";

import { useState } from "react";
import { Linking, StyleSheet, Text, View } from "react-native";

import type { GateAnswer, RunGate } from "@maxhq/shared/bindings";
import {
	answerable,
	answerResult,
	answerWords,
	commentToSend,
	phonesBarredNote,
	unanswerableNote,
} from "@maxhq/shared/run-gates/answer";
import { canDismissGate, dismissGate } from "@maxhq/shared/run-gates/dismiss";
import { runGateCard } from "@maxhq/shared/run-gates/gates";
import { noticesOf } from "@maxhq/shared/ui/inbox-notice";
import { formatSpanShort } from "@maxhq/shared/status/format";
import type { ViewState } from "@maxhq/shared/view/replica";

import { useServices } from "../../services";
import { color, radius, size, tint } from "../../theme";
import { Button } from "../../ui/Button";
import { ExternalLink, UserCheck } from "../../ui/glyphs";
import { DismissButton } from "../inbox/DismissButton";
import { NeedsSwitch, useLetsPhone } from "../phone/everything";
import { GateAnswerSheet } from "./GateAnswerSheet";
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
	const services = useServices();
	const { source } = services;
	const lets = useLetsPhone(gate.device);
	const [asking, setAsking] = useState<GateAnswer | null>(null);
	const [sending, setSending] = useState(false);
	const [failure, setFailure] = useState<string | null>(null);
	const card = runGateCard(view, gate, now);
	const dismissed = gate.dismissed === true;
	const WORDS = answerWords(card);
	const facts = gateFacts(card);
	const canAnswer = answerable(view, gate);
	const why = unanswerableNote(view, gate);
	const barred = lets ? phonesBarredNote(view, gate) : null;
	const mayApprove = lets && barred === null;

	const send = async (answer: GateAnswer, comment: string) => {
		setSending(true);
		setFailure(null);
		const said = answerResult(
			await source.answerRunGate(gate.id, answer, commentToSend(comment)),
			gate
		);
		setSending(false);
		// Once the forge takes it, the gate leaves and its review takes its
		// place; a refusal stays on the sheet to be read.
		if (said.ok) setAsking(null);
		else setFailure(said.text);
	};

	return (
		<View
			style={[styles.card, dismissed && styles.dismissed, marked && styles.marked]}
			accessibilityLabel={t("Run waiting for your review: {{title}}", { title: card.title })}
		>
			<View style={styles.head}>
				<UserCheck size={16} strokeWidth={2} color={color.primary} />
				<Text style={styles.title} numberOfLines={2}>
					{card.title}
				</Text>
				<Text style={styles.since}>{formatSpanShort(Math.max(0, now - card.since))}</Text>
				{canDismissGate(view, gate) ? (
					<DismissButton
						dismissed={dismissed}
						onPress={() =>
							void dismissGate(noticesOf(services), gate, card.title, !dismissed)
						}
					/>
				) : null}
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
			{why ? <Text style={styles.found}>{why}</Text> : null}
			<Text style={styles.found}>
				{t("Found by {{device}}", { device: card.deviceName })}
			</Text>
			{canAnswer ? (
				<View>
					<View style={styles.buttons}>
						<Button
							label={WORDS.reject}
							tone="danger"
							grow={1}
							onPress={() => {
								setFailure(null);
								setAsking("reject");
							}}
						/>
						<Button
							label={WORDS.approve}
							tone="primary"
							grow={1}
							disabled={!mayApprove}
							onPress={() => {
								setFailure(null);
								setAsking("approve");
							}}
						/>
					</View>
					{!lets ? <NeedsSwitch /> : null}
					{barred ? <Text style={styles.hint}>{barred}</Text> : null}
				</View>
			) : null}
			<View style={styles.buttons}>
				<Button
					label={card.forgeLink}
					small
					tone={canAnswer ? "link" : "secondary"}
					icon={
						<ExternalLink
							size={14}
							strokeWidth={2}
							color={canAnswer ? color.primary : color.foreground}
						/>
					}
					hint={card.forgeLinkHint}
					onPress={() => {
						Linking.openURL(card.url).catch(() => {});
					}}
				/>
			</View>
			<GateAnswerSheet
				card={card}
				answer={asking}
				sending={sending}
				failure={failure}
				onCancel={() => setAsking(null)}
				onSend={(comment) => {
					if (asking) void send(asking, comment);
				}}
			/>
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
	dismissed: { borderColor: color.input },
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
	hint: { color: color.mutedForeground, fontSize: size.small, marginTop: 6 },
	buttons: { flexDirection: "row", gap: 8 },
});
