// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The In the conversation page: how much of a finished turn shows, each
// choice with a small example of it, and whether the end of a turn says
// which files its edit tools edited.

import { useI18n } from "@maxhq/shared/i18n";

import { Pressable, StyleSheet, Text, View } from "react-native";

import {
	STEPS_LABEL,
	STEPS_NAMES,
	STEPS_NOTE,
	STEPS_NOTES,
	STEPS_SHOWN,
	stepsExample,
} from "@maxhq/shared/settings/steps";
import {
	CONVERSATION_LABEL,
	TURN_EDITS_LABEL,
	TURN_EDITS_NOTE,
} from "@maxhq/shared/settings/turn-edits";
import type { StepsShown } from "@maxhq/shared/timeline/folds";

import { color, radius, size } from "../../theme";
import { Card, CardRow } from "../../ui/Card";
import { Check } from "../../ui/glyphs";
import { Toggle } from "../../ui/Toggle";
import { stepsPref } from "./steps-pref";
import { turnEditsPref } from "./turn-edits-pref";

// A turn as `shown` leaves it, for the eyes alone.
const Example = ({ shown }: { shown: StepsShown }) => (
	<View
		accessibilityElementsHidden
		importantForAccessibility="no-hide-descendants"
		style={styles.example}
	>
		{stepsExample(shown).map(({ id, look, text }) => (
			<Text key={id} numberOfLines={1} style={[styles.line, styles[look]]}>
				{look === "fold" ? `${text} ›` : text}
			</Text>
		))}
	</View>
);

const Choice = ({ shown, picked }: { shown: StepsShown; picked: boolean }) => {
	const { t } = useI18n();
	return (
		<Pressable
			accessibilityRole="radio"
			accessibilityState={{ checked: picked }}
			accessibilityLabel={`${t(STEPS_NAMES[shown])}. ${t(STEPS_NOTES[shown])}`}
			onPress={() => stepsPref.set(shown)}
			style={({ pressed }) => [styles.choice, pressed && styles.pressed]}
		>
			<View style={styles.head}>
				<View style={styles.words}>
					<Text style={styles.name}>{t(STEPS_NAMES[shown])}</Text>
					<Text style={styles.note}>{t(STEPS_NOTES[shown])}</Text>
				</View>
				{picked ? <Check size={16} strokeWidth={2.4} color={color.primary} /> : null}
			</View>
			<Example shown={shown} />
		</Pressable>
	);
};

export const ConversationSection = () => {
	const { t } = useI18n();
	const steps = stepsPref.use();
	const edits = turnEditsPref.use();
	return (
		<Card title={t(CONVERSATION_LABEL)}>
			<CardRow label={t(STEPS_LABEL)} note={t(STEPS_NOTE)} />
			<View accessibilityRole="radiogroup">
				{STEPS_SHOWN.map((shown) => (
					<Choice key={shown} shown={shown} picked={shown === steps} />
				))}
			</View>
			<CardRow label={t(TURN_EDITS_LABEL)} note={t(TURN_EDITS_NOTE)}>
				<Toggle label={t(TURN_EDITS_LABEL)} value={edits} onChange={turnEditsPref.set} />
			</CardRow>
		</Card>
	);
};

const styles = StyleSheet.create({
	choice: { gap: 8, paddingHorizontal: 14, paddingVertical: 10 },
	pressed: { backgroundColor: color.accent },
	head: { flexDirection: "row", alignItems: "center", gap: 12 },
	words: { flex: 1, gap: 1 },
	name: { color: color.foreground, fontSize: size.small },
	note: { color: color.mutedForeground, fontSize: size.meta },
	example: {
		gap: 4,
		padding: 10,
		borderRadius: radius.md,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: color.border,
		backgroundColor: color.background,
	},
	line: { fontSize: size.meta },
	you: {
		alignSelf: "flex-end",
		paddingHorizontal: 8,
		paddingVertical: 3,
		borderRadius: radius.md,
		overflow: "hidden",
		color: color.foreground,
		backgroundColor: color.secondary,
	},
	agent: { color: color.foreground },
	step: { color: color.mutedForeground },
	fold: { color: color.mutedForeground },
});
