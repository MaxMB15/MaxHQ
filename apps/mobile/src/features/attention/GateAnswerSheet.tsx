// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The sheet Approve and Reject open on a run's card: what answering does,
// named first, an optional comment for the forge where it keeps one, the
// line that says a public repository's review is public, and Cancel beside
// the button that sends it. A refusal stays on the sheet to be read. Back
// or a tap above it cancels, unless the answer is on its way.

import { useI18n } from "@maxhq/shared/i18n";

import { useState } from "react";
import { KeyboardAvoidingView, Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import type { GateAnswer } from "@maxhq/shared/bindings";
import { answerHeading, answerRisk, answerWords } from "@maxhq/shared/run-gates/answer";
import type { RunGateCard } from "@maxhq/shared/run-gates/gates";

import { color, radius, size } from "../../theme";
import { Button } from "../../ui/Button";
import { TextField } from "../tasks/fields";

const Form = ({
	card,
	answer,
	sending,
	failure,
	onCancel,
	onSend,
}: {
	card: RunGateCard;
	answer: GateAnswer;
	sending: boolean;
	failure: string | null;
	onCancel: () => void;
	onSend: (comment: string) => void;
}) => {
	useI18n();
	const insets = useSafeAreaInsets();
	const [comment, setComment] = useState("");
	const approve = answer === "approve";
	const WORDS = answerWords(card);
	return (
		<View
			accessibilityViewIsModal
			onAccessibilityEscape={onCancel}
			style={[styles.sheet, { paddingBottom: insets.bottom + 12 }]}
		>
			<Text accessibilityRole="header" style={styles.title}>
				{answerHeading(card, answer)}
			</Text>
			<Text style={approve ? styles.risk : styles.note}>{answerRisk(card, answer)}</Text>
			{WORDS.takesComment ? (
				<>
					<TextField
						label={WORDS.comment}
						value={comment}
						onChange={setComment}
						placeholder={WORDS.commentPlaceholder}
						lines={2}
					/>
					<Text style={styles.small}>{WORDS.publicNote}</Text>
				</>
			) : null}
			{failure ? (
				<Text accessibilityRole="alert" style={styles.error}>
					{failure}
				</Text>
			) : null}
			<View style={styles.buttons}>
				<Button label={WORDS.cancel} grow={1} disabled={sending} onPress={onCancel} />
				<Button
					label={
						sending ? WORDS.sending : approve ? WORDS.approveAndStart : WORDS.rejectRun
					}
					tone={approve ? "primary" : "danger"}
					grow={1.4}
					disabled={sending}
					onPress={() => onSend(comment)}
				/>
			</View>
		</View>
	);
};

/** The sheet, shown while `answer` is set. */
export const GateAnswerSheet = ({
	card,
	answer,
	sending,
	failure,
	onCancel,
	onSend,
}: {
	card: RunGateCard;
	answer: GateAnswer | null;
	sending: boolean;
	failure: string | null;
	onCancel: () => void;
	onSend: (comment: string) => void;
}) => {
	const cancel = () => {
		if (!sending) onCancel();
	};
	return (
		<Modal
			visible={answer !== null}
			transparent
			animationType="slide"
			statusBarTranslucent
			navigationBarTranslucent
			onRequestClose={cancel}
		>
			<KeyboardAvoidingView behavior="padding" style={styles.scrim}>
				<Pressable accessible={false} style={styles.away} onPress={cancel} />
				{/* A fresh form each time, so the comment starts empty. */}
				{answer !== null ? (
					<Form
						card={card}
						answer={answer}
						sending={sending}
						failure={failure}
						onCancel={cancel}
						onSend={onSend}
					/>
				) : null}
			</KeyboardAvoidingView>
		</Modal>
	);
};

const styles = StyleSheet.create({
	scrim: { flex: 1, justifyContent: "flex-end", backgroundColor: "rgba(0, 0, 0, 0.55)" },
	away: { flex: 1 },
	sheet: {
		gap: 12,
		paddingTop: 16,
		paddingHorizontal: 16,
		borderTopLeftRadius: radius.lg,
		borderTopRightRadius: radius.lg,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: color.border,
		backgroundColor: color.card,
	},
	title: { color: color.foregroundStrong, fontSize: size.heading, fontWeight: "600" },
	risk: { color: color.connectingText, fontSize: size.small },
	note: { color: color.secondaryForeground, fontSize: size.small },
	small: { color: color.mutedForeground, fontSize: size.tiny },
	error: { color: color.errorText, fontSize: size.small },
	buttons: { flexDirection: "row", gap: 10 },
});
