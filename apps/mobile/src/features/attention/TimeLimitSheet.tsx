// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The sheet Time limit opens on a card that asks for access: how long the
// access lasts, picked from 15 min, 1 h, 4 h and 1 day or typed in hours
// and minutes, when it would end, and Cancel beside the button that allows
// it for that long. It starts at an hour each time it opens. Back or a tap
// above it cancels.

import { useI18n } from "@maxhq/shared/i18n";

import { useState } from "react";
import { KeyboardAvoidingView, Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { type TimeLimitDraft, timeLimitDraft } from "@maxhq/shared/agent-access/time-limit";
import type { AttentionAnswer } from "@maxhq/shared/bindings";
import { useNow } from "@maxhq/shared/lib/clock";

import { color, radius, size, tint, TOUCH } from "../../theme";
import { Button } from "../../ui/Button";
import { TextField } from "../tasks/fields";
import { timeLimitShown } from "./time-limit";

const Form = ({
	what,
	onCancel,
	onAllow,
}: {
	what: string;
	onCancel: () => void;
	onAllow: (answer: AttentionAnswer) => void;
}) => {
	const { t } = useI18n();
	const insets = useSafeAreaInsets();
	const now = useNow(15_000);
	const [draft, setDraft] = useState<TimeLimitDraft>(() => timeLimitDraft());
	const shown = timeLimitShown(draft, now);
	return (
		<View
			accessibilityViewIsModal
			onAccessibilityEscape={onCancel}
			style={[styles.sheet, { paddingBottom: insets.bottom + 12 }]}
		>
			<View style={styles.head}>
				<Text accessibilityRole="header" style={styles.title}>
					{t("Time limit")}
				</Text>
				<Text style={styles.note}>{what}</Text>
			</View>
			<View style={styles.picks}>
				{shown.picks.map((pick) => (
					<Pressable
						key={pick.minutes}
						accessibilityRole="radio"
						accessibilityState={{ checked: pick.picked }}
						onPress={() => setDraft(timeLimitDraft(pick.minutes))}
						style={({ pressed }) => [
							styles.pick,
							pick.picked && styles.picked,
							pressed && !pick.picked && styles.pressed,
						]}
					>
						<Text style={[styles.pickLabel, pick.picked && styles.pickedLabel]}>
							{pick.label}
						</Text>
					</Pressable>
				))}
			</View>
			<View style={styles.fields}>
				<View style={styles.half}>
					<TextField
						label={t("Hours")}
						value={draft.hours}
						onChange={(hours) => setDraft((d) => ({ ...d, hours }))}
						keyboardType="number-pad"
					/>
				</View>
				<View style={styles.half}>
					<TextField
						label={t("Minutes")}
						value={draft.minutes}
						onChange={(minutes) => setDraft((d) => ({ ...d, minutes }))}
						keyboardType="number-pad"
					/>
				</View>
			</View>
			{shown.error ? (
				<Text accessibilityRole="alert" style={styles.error}>
					{shown.error}
				</Text>
			) : (
				<Text accessibilityLiveRegion="polite" style={styles.note}>
					{shown.ends}
				</Text>
			)}
			<View style={styles.buttons}>
				<Button label={t("Cancel")} grow={1} onPress={onCancel} />
				<Button
					label={shown.confirm ?? t("Allow")}
					tone="primary"
					grow={1.4}
					disabled={shown.answer === null}
					onPress={() => shown.answer && onAllow(shown.answer)}
				/>
			</View>
		</View>
	);
};

/**
 * The sheet, shown while `what` is set: the Time limit option's line, such
 * as "iOS Simulator leases on Mac until a time you pick."
 */
export const TimeLimitSheet = ({
	what,
	onCancel,
	onAllow,
}: {
	what: string | null;
	onCancel: () => void;
	/** Called with the answer that allows it for the time picked. */
	onAllow: (answer: AttentionAnswer) => void;
}) => (
	<Modal
		visible={what !== null}
		transparent
		animationType="slide"
		statusBarTranslucent
		navigationBarTranslucent
		onRequestClose={onCancel}
	>
		<KeyboardAvoidingView behavior="padding" style={styles.scrim}>
			<Pressable accessible={false} style={styles.away} onPress={onCancel} />
			{/* A fresh form each time, so it starts at an hour. */}
			{what !== null ? <Form what={what} onCancel={onCancel} onAllow={onAllow} /> : null}
		</KeyboardAvoidingView>
	</Modal>
);

const styles = StyleSheet.create({
	scrim: { flex: 1, justifyContent: "flex-end", backgroundColor: "rgba(0, 0, 0, 0.55)" },
	away: { flex: 1 },
	sheet: {
		gap: 14,
		paddingTop: 16,
		paddingHorizontal: 16,
		borderTopLeftRadius: radius.lg,
		borderTopRightRadius: radius.lg,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: color.border,
		backgroundColor: color.card,
	},
	head: { gap: 4 },
	title: { color: color.foregroundStrong, fontSize: size.heading, fontWeight: "600" },
	note: { color: color.mutedForeground, fontSize: size.small },
	picks: { flexDirection: "row", gap: 6 },
	pick: {
		flex: 1,
		minHeight: TOUCH - 4,
		alignItems: "center",
		justifyContent: "center",
		paddingHorizontal: 6,
		borderRadius: radius.sm,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: color.input,
		backgroundColor: color.secondary,
	},
	picked: { borderColor: tint(color.primary, 0.6), backgroundColor: tint(color.primary, 0.14) },
	pressed: { backgroundColor: color.accent },
	pickLabel: { color: color.foreground, fontSize: size.small, fontWeight: "500" },
	pickedLabel: { color: color.foregroundStrong },
	fields: { flexDirection: "row", gap: 10 },
	half: { flex: 1 },
	error: { color: color.errorText, fontSize: size.small },
	buttons: { flexDirection: "row", gap: 10 },
});
