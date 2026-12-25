// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A field for a branch, for what one starts from, or for a repository to
// clone, as the desktop's: free text, with a few names that match what you
// typed under it, a branch with its PR or that an agent works on it. A tap
// fills the field.

import { useMemo } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { type Suggestion, branchTag } from "@maxhq/shared/new-agent/branch";

import { color, font, radius, size, TOUCH } from "../../theme";
import { Hint, TextField } from "../tasks/fields";
import { shownBranches } from "./form";

/** A suggestion's height; its slop takes a touch to 44. */
const CHIP = 30;
const SLOP = { top: (TOUCH - CHIP) / 2, bottom: (TOUCH - CHIP) / 2 };

export const SuggestField = ({
	label,
	value,
	onChange,
	suggestions,
	placeholder,
	note = null,
	disabled = false,
}: {
	label: string;
	value: string;
	onChange: (value: string) => void;
	suggestions: readonly Suggestion[];
	placeholder: string;
	/** A line under the field. */
	note?: string | null;
	disabled?: boolean;
}) => {
	const shown = useMemo(
		() => (disabled ? [] : shownBranches(suggestions, value)),
		[disabled, suggestions, value]
	);
	return (
		<View style={styles.field}>
			<TextField
				label={label}
				value={value}
				onChange={onChange}
				placeholder={placeholder}
				disabled={disabled}
				mono
			/>
			{shown.length > 0 ? (
				<View style={styles.chips}>
					{shown.map((s) => {
						const tag = branchTag(s);
						return (
							<Pressable
								key={s.name}
								accessibilityRole="button"
								accessibilityLabel={tag ? `${s.name}, ${tag}` : s.name}
								hitSlop={SLOP}
								onPress={() => onChange(s.name)}
								style={({ pressed }) => [styles.chip, pressed && styles.pressed]}
							>
								<Text style={styles.name} numberOfLines={1}>
									{s.name}
								</Text>
								{tag ? <Text style={styles.tag}>{tag}</Text> : null}
							</Pressable>
						);
					})}
				</View>
			) : null}
			{note ? <Hint>{note}</Hint> : null}
		</View>
	);
};

const styles = StyleSheet.create({
	field: { gap: 8 },
	chips: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
	chip: {
		maxWidth: "100%",
		height: CHIP,
		flexDirection: "row",
		alignItems: "center",
		gap: 6,
		paddingHorizontal: 9,
		borderRadius: radius.sm,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: color.input,
		backgroundColor: color.secondary,
	},
	pressed: { backgroundColor: color.accent },
	name: { flexShrink: 1, color: color.foreground, fontFamily: font.mono, fontSize: size.meta },
	tag: { color: color.secondaryForeground, fontSize: size.tiny },
});
