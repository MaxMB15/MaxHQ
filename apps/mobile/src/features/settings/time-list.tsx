// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A setting that is a list of times, such as an action's reminders or what
// Later offers: each time as a chip with its remove button, then Add, which
// offers the presets the list doesn't have and Custom… for a time of your
// own. Each change saves as you make it, shortest first.

import { useI18n } from "@maxhq/shared/i18n";

import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { minutesText } from "@maxhq/shared/settings/minutes";
import { addTime, type Range, removeTime, timesToAdd } from "@maxhq/shared/settings/custom-number";

import { color, radius, size } from "../../theme";
import { Button } from "../../ui/Button";
import { choose } from "../../ui/choose";
import { Close } from "../../ui/Icon";
import { CardBody } from "../devices/section";
import { CustomValue } from "./custom-value";

export const TimeList = ({
	label,
	sub,
	times,
	presets,
	range,
	most,
	least,
	off,
	onChange,
}: {
	label: string;
	sub: string;
	/** The times, in minutes, shortest first. */
	times: readonly number[];
	presets: readonly number[];
	range: Range;
	/** How many it may hold. */
	most: number;
	/** How many it must keep, so the last one can't go when it needs one. */
	least: number;
	off: boolean;
	onChange: (times: number[]) => void;
}) => {
	const { t } = useI18n();
	const [typing, setTyping] = useState(false);
	const offered = timesToAdd(presets, times);
	const full = times.length >= most;
	const add = () =>
		choose(label, [
			...offered.map((minutes) => ({
				label: minutesText(minutes),
				pick: () => onChange(addTime(times, minutes, most)),
			})),
			{ label: t("Custom…"), pick: () => setTyping(true) },
		]);
	return (
		<>
			<CardBody>
				<Text style={styles.label}>{label}</Text>
				<Text style={styles.sub}>{sub}</Text>
				<View style={styles.chips}>
					{times.length === 0 ? <Text style={styles.none}>{t("None")}</Text> : null}
					{times.map((minutes) => (
						<View key={minutes} style={[styles.chip, off && styles.dim]}>
							<Text style={styles.chipText}>{minutesText(minutes)}</Text>
							<Pressable
								accessibilityRole="button"
								accessibilityLabel={t("Remove {{time}}", {
									time: minutesText(minutes),
								})}
								accessibilityState={{ disabled: off || times.length <= least }}
								disabled={off || times.length <= least}
								onPress={() => onChange(removeTime(times, minutes))}
								hitSlop={6}
								style={({ pressed }) => [
									styles.remove,
									pressed && styles.pressed,
									times.length <= least && styles.dim,
								]}
							>
								<Close size={11} />
							</Pressable>
						</View>
					))}
				</View>
				<View style={styles.buttons}>
					<Button label={t("Add")} small disabled={off || full} onPress={add} />
				</View>
			</CardBody>
			{typing && !off ? (
				<CustomValue
					range={range}
					value={times[times.length - 1] ?? presets[0] ?? range.low}
					label={label}
					onCancel={() => setTyping(false)}
					onSave={(minutes) => {
						setTyping(false);
						onChange(addTime(times, minutes, most));
					}}
				/>
			) : null}
		</>
	);
};

const styles = StyleSheet.create({
	label: { color: color.foreground, fontSize: size.small },
	sub: { color: color.mutedForeground, fontSize: size.meta },
	chips: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 },
	chip: {
		flexDirection: "row",
		alignItems: "center",
		minHeight: 32,
		paddingLeft: 10,
		borderRadius: radius.md,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: color.input,
		backgroundColor: color.secondary,
		overflow: "hidden",
	},
	chipText: { color: color.foreground, fontSize: size.meta, fontWeight: "500" },
	remove: { paddingHorizontal: 9, alignSelf: "stretch", justifyContent: "center" },
	pressed: { backgroundColor: color.accent },
	none: { color: color.mutedForeground, fontSize: size.small },
	buttons: { flexDirection: "row", gap: 8 },
	dim: { opacity: 0.55 },
});
