// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Custom… for a setting that offers presets: a field for a whole number in
// the setting's unit, its range under it, then Cancel and Save. It opens
// under the picker rather than over it, since the picker's own sheet is
// still closing, as a Compact at point's does. A number out of range says
// so in red, and nothing changes. A picker beside it offers Custom… last.

import { useI18n } from "@maxhq/shared/i18n";

import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import type { Option } from "@maxhq/shared/new-agent/spec";
import {
	CUSTOM,
	type Range,
	rangeHint,
	typedWhole,
	unitLabel,
	withCustom,
} from "@maxhq/shared/settings/custom-number";

import { color, size } from "../../theme";
import { Button } from "../../ui/Button";
import { CardBody, type Note } from "../devices/section";
import { TextField } from "../tasks/fields";
import { PickRow } from "./device-parts";
/** The field Custom… opens. */
export const CustomValue = ({
	range,
	value,
	label,
	onSave,
	onCancel,
}: {
	range: Range;
	/** What it is now, to start the field at. */
	value: number;
	/** The setting, as the field's label for a plain number. */
	label: string;
	onSave: (value: number) => void;
	onCancel: () => void;
}) => {
	const { t } = useI18n();
	const [text, setText] = useState(() => String(value));
	const [wrong, setWrong] = useState(false);
	const save = () => {
		const typed = typedWhole(text, range, value);
		if (typed === null) setWrong(true);
		else onSave(typed);
	};
	return (
		<CardBody>
			<TextField
				label={unitLabel(range.unit, label)}
				value={text}
				onChange={(next) => {
					setText(next);
					setWrong(false);
				}}
				keyboardType="number-pad"
			/>
			<Text
				accessibilityRole={wrong ? "alert" : undefined}
				style={wrong ? styles.wrong : styles.hint}
			>
				{rangeHint(range)}
			</Text>
			<View style={styles.buttons}>
				<Button label={t("Cancel")} grow={1} onPress={onCancel} />
				<Button label={t("Save")} tone="primary" grow={1} onPress={save} />
			</View>
		</CardBody>
	);
};

/**
 * A picker of presets with Custom… after them, which opens a field under
 * it for a value of your own.
 */
export const PresetRow = ({
	label,
	sub,
	value,
	options,
	range,
	off,
	note,
	onSave,
}: {
	label: string;
	sub: string | null;
	value: number;
	/** The presets, with the value set now among them. */
	options: readonly Option[];
	range: Range;
	off: boolean;
	note?: Note | null;
	onSave: (value: number) => void;
}) => {
	const [typing, setTyping] = useState(false);
	return (
		<View>
			<PickRow
				label={label}
				sub={sub}
				value={String(value)}
				options={withCustom(options)}
				off={off}
				note={note}
				onPick={(picked) => {
					setTyping(picked === CUSTOM);
					if (picked !== CUSTOM) onSave(Number(picked));
				}}
			/>
			{typing && !off ? (
				<CustomValue
					range={range}
					value={value}
					label={label}
					onCancel={() => setTyping(false)}
					onSave={(typed) => {
						setTyping(false);
						onSave(typed);
					}}
				/>
			) : null}
		</View>
	);
};

const styles = StyleSheet.create({
	hint: { color: color.mutedForeground, fontSize: size.meta },
	wrong: { color: color.errorText, fontSize: size.meta },
	buttons: { flexDirection: "row", gap: 10 },
});
