// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The sheet Approve and Reject open on a run's card: what answering does,
// named first, an optional comment for the forge where it keeps one, the
// line that says a public repository's review is public, and Cancel beside
// the button that sends it. A refusal stays on the sheet to be read. Back
// or a tap above it cancels, unless the answer is on its way.

import { useI18n } from "@maxhq/shared/i18n";

import { useState } from "react";
import { StyleSheet, Text } from "react-native";

import type { GateAnswer } from "@maxhq/shared/bindings";
import { answerHeading, answerRisk, answerWords } from "@maxhq/shared/run-gates/answer";
import type { RunGateCard } from "@maxhq/shared/run-gates/gates";

import { color, size } from "../../theme";
import { Button } from "../../ui/Button";
import { FormButtons, FormDialog } from "../../ui/FormDialog";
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
	const [comment, setComment] = useState("");
	const approve = answer === "approve";
	const WORDS = answerWords(card);
	return (
		<>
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
			<FormButtons>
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
			</FormButtons>
		</>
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
		<FormDialog
			open={answer !== null}
			sheet
			title={answer !== null ? answerHeading(card, answer) : ""}
			gap={12}
			onClose={cancel}
		>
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
		</FormDialog>
	);
};

const styles = StyleSheet.create({
	risk: { color: color.connectingText, fontSize: size.small },
	note: { color: color.secondaryForeground, fontSize: size.small },
	small: { color: color.mutedForeground, fontSize: size.tiny },
	error: { color: color.errorText, fontSize: size.small },
});
