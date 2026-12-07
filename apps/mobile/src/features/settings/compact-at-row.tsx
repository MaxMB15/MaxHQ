// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Custom… under a Compact at picker, for an agent or for a device's agents:
// a field for a point of your own, in thousands of tokens, then Cancel and
// Save. It opens under the picker rather than over it, since the picker's
// own sheet is still closing. A point it won't take says so in red, and
// nothing changes.

import { useI18n } from "@maxhq/shared/i18n";

import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import { compactAtField, compactAtHint, compactAtTyped } from "@maxhq/shared/settings/compact-at";

import { color, size } from "../../theme";
import { Button } from "../../ui/Button";
import { CardBody } from "../devices/section";
import { TextField } from "../tasks/fields";

export const CompactAtRow = ({
	tokens,
	onSave,
	onCancel,
}: {
	/** Where it compacts now, in tokens, to start the field at, or null for none. */
	tokens: number | null;
	onSave: (tokens: number) => void;
	onCancel: () => void;
}) => {
	const { t } = useI18n();
	const [text, setText] = useState(() => compactAtField(tokens));
	const [wrong, setWrong] = useState(false);
	const save = () => {
		const typed = compactAtTyped(text);
		if (typed === null) setWrong(true);
		else onSave(typed);
	};
	return (
		<CardBody>
			<TextField
				label={t("Tokens")}
				value={text}
				onChange={(next) => {
					setText(next);
					setWrong(false);
				}}
				placeholder="250"
				keyboardType="number-pad"
			/>
			<Text
				accessibilityRole={wrong ? "alert" : undefined}
				style={wrong ? styles.wrong : styles.hint}
			>
				{compactAtHint(wrong)}
			</Text>
			<View style={styles.buttons}>
				<Button label={t("Cancel")} grow={1} onPress={onCancel} />
				<Button label={t("Save")} tone="primary" grow={1} onPress={save} />
			</View>
		</CardBody>
	);
};

const styles = StyleSheet.create({
	hint: { color: color.mutedForeground, fontSize: size.meta },
	wrong: { color: color.errorText, fontSize: size.meta },
	buttons: { flexDirection: "row", gap: 10 },
});
