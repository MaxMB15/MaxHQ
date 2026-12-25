// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The sheet a reply or a review is written in, above the keyboard. The text
// stays until it's sent, so closing the sheet loses nothing.

import { useI18n } from "@maxhq/shared/i18n";

import { type ComponentRef, type ReactNode, useRef } from "react";
import { StyleSheet } from "react-native";

import type { Note } from "@maxhq/shared/data/failure";
import { useWritten } from "@maxhq/shared/pulls/written";

import { size } from "../../theme";
import { Button } from "../../ui/Button";
import { Input } from "../../ui/Field";
import { FormButtons, FormDialog } from "../../ui/FormDialog";
import { ActedNote } from "./look";

export const WriteSheet = ({
	open,
	title,
	hint,
	textKey,
	busy,
	blocked = false,
	note,
	needsText = true,
	children,
	onSend,
	onClose,
}: {
	open: boolean;
	title: string;
	/** What to write, in the empty box. */
	hint: string;
	/** What the text is kept under until it's sent. */
	textKey: string;
	/** Whether it's being sent. */
	busy: boolean;
	/** Whether Send is off for another reason, which `children` say. */
	blocked?: boolean;
	/** Why the last one didn't go. */
	note: Note | null;
	/** Whether Send waits for words. */
	needsText?: boolean;
	/** What goes between the box and its buttons. */
	children?: ReactNode;
	/** Sends `body`, and resolves with whether it went. */
	onSend: (body: string) => Promise<boolean>;
	onClose: () => void;
}) => {
	const { t } = useI18n();
	const [text, setText] = useWritten(textKey);
	const input = useRef<ComponentRef<typeof Input>>(null);
	const send = async () => {
		if (!(await onSend(text))) return;
		setText("");
		onClose();
	};
	return (
		<FormDialog
			open={open}
			sheet
			title={title}
			onShow={() => input.current?.focus()}
			onClose={onClose}
		>
			<Input
				ref={input}
				multiline
				value={text}
				editable={!busy}
				onChangeText={setText}
				placeholder={hint}
				accessibilityLabel={title}
				style={styles.text}
			/>
			{children}
			<ActedNote note={note?.error ? note : null} />
			<FormButtons>
				<Button label={t("Close")} grow={1} onPress={onClose} />
				<Button
					label={busy ? t("Sending") : t("Send")}
					tone="primary"
					grow={1}
					disabled={busy || blocked || (needsText && text.trim() === "")}
					onPress={() => void send()}
				/>
			</FormButtons>
		</FormDialog>
	);
};

const styles = StyleSheet.create({
	text: {
		minHeight: 96,
		maxHeight: 220,
		paddingTop: 10,
		paddingBottom: 10,
		fontSize: size.body,
		textAlignVertical: "top",
	},
});
