// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A labeled date or time field with the phone's own picker, on the
// phone's clock: on iOS the compact picker, which opens its calendar or
// clock in place and names months and days in MaxHQ's language with the
// phone's region, and shows the 24-hour clock MaxHQ writes; on Android a box with the value in MaxHQ's language that
// opens the system's dialog, which Android draws in the phone's language.
//
// The compact picker takes more width than it draws, by an amount that
// depends on the language, and draws at the right end of it. So on iOS it
// stands at the right of its label's line, where that doesn't show.

import { clockLocale, formatDate, regionalLocale, useI18n } from "@maxhq/shared/i18n";
import { formatClock } from "@maxhq/shared/status/format";

import DateTimePicker, { DateTimePickerAndroid } from "@react-native-community/datetimepicker";
import { useLocales } from "expo-localization";
import type { ReactNode } from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";

import { color, radius, size, TOUCH } from "../theme";

/** A date and its time: a line each on iOS, and side by side on Android where they fit. */
export const DateAndTime = ({ children }: { children: ReactNode }) => (
	<View style={styles.pair}>{children}</View>
);

export const DateTimeField = ({
	label,
	mode,
	value,
	onChange,
	minimumDate,
}: {
	label: string;
	mode: "date" | "time";
	value: Date;
	/** Takes the picked moment: a new day at the same time, or a new time on the same day. */
	onChange: (value: Date) => void;
	minimumDate?: Date;
}) => {
	const { language } = useI18n();
	// The Region setting, which can differ from the region of the phone's language.
	const region = useLocales()[0].regionCode;
	const field =
		Platform.OS === "ios" ? (
			<DateTimePicker
				accessibilityLabel={label}
				value={value}
				mode={mode}
				display="compact"
				locale={mode === "time" ? clockLocale(language) : regionalLocale(language, region)}
				minimumDate={minimumDate}
				themeVariant="dark"
				accentColor={color.primary}
				onValueChange={(_, picked) => onChange(picked)}
			/>
		) : (
			<Pressable
				accessibilityRole="button"
				accessibilityLabel={label}
				onPress={() =>
					DateTimePickerAndroid.open({
						value,
						mode,
						is24Hour: true,
						minimumDate,
						onValueChange: (_, picked) => onChange(picked),
					})
				}
				style={({ pressed }) => [styles.box, pressed && styles.pressed]}
			>
				<Text style={styles.value}>
					{mode === "date"
						? formatDate(value, { day: "numeric", month: "short", year: "numeric" })
						: formatClock(value.getTime())}
				</Text>
			</Pressable>
		);
	return (
		<View style={Platform.OS === "ios" ? styles.line : styles.field}>
			<Text style={styles.label}>{label}</Text>
			<View style={styles.picker}>{field}</View>
		</View>
	);
};

const styles = StyleSheet.create({
	pair: { flexDirection: "row", flexWrap: "wrap", columnGap: 18, rowGap: 6 },
	field: { gap: 6 },
	line: {
		width: "100%",
		flexDirection: "row",
		alignItems: "center",
		justifyContent: "space-between",
		gap: 12,
	},
	label: {
		flexShrink: 1,
		color: color.secondaryForeground,
		fontSize: size.meta,
		fontWeight: "500",
	},
	picker: { minHeight: TOUCH, alignItems: "flex-start", justifyContent: "center" },
	box: {
		minHeight: TOUCH,
		minWidth: 120,
		justifyContent: "center",
		borderRadius: radius.md,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: color.input,
		backgroundColor: color.subpanel,
		paddingHorizontal: 12,
	},
	pressed: { backgroundColor: color.accent },
	value: { color: color.foreground, fontSize: size.body },
});
