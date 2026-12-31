// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The one question whether MaxHQ may count this phone, as a sheet over the
// agent list with all that a yes sends. Closing it is a no, and a tap beside
// it does nothing. It only comes while the list is in front with no other
// sheet over it and the keyboard away.

import { useI18n } from "@maxhq/shared/i18n";

import { useIsFocused } from "@react-navigation/native";
import { useEffect, useState } from "react";
import {
	Keyboard,
	Linking,
	ScrollView,
	StyleSheet,
	Text,
	useWindowDimensions,
	View,
} from "react-native";
import { useStore } from "zustand";

import {
	answerCounting,
	COUNTING_WORDS,
	PRIVACY_URL,
	useAsksCounting,
	useCountingDue,
} from "@maxhq/shared/counting/counting";

import { useAppActive, useServices } from "../../services";
import { color, size } from "../../theme";
import { Button } from "../../ui/Button";
import { sheetState } from "../../ui/choose-sheet";
import { FormDialog } from "../../ui/FormDialog";
import { noticesOf } from "../inbox/notices";
import { useCustomSnoozeOpen } from "../inbox/CustomSnooze";

const useKeyboardUp = (): boolean => {
	const [up, setUp] = useState(() => Keyboard.isVisible());
	useEffect(() => {
		const show = Keyboard.addListener("keyboardDidShow", () => setUp(true));
		const hide = Keyboard.addListener("keyboardDidHide", () => setUp(false));
		return () => {
			show.remove();
			hide.remove();
		};
	}, []);
	return up;
};

/** What a yes sends, in full. */
const Sends = () => (
	<View style={styles.words}>
		<Text style={styles.text}>{COUNTING_WORDS.ifYes}</Text>
		{COUNTING_WORDS.sends.map((line) => (
			<View key={line} style={styles.line}>
				<Text style={styles.text} accessible={false}>
					{"\u2022"}
				</Text>
				<Text style={[styles.text, styles.item]}>{line}</Text>
			</View>
		))}
		<Text style={styles.text}>
			{COUNTING_WORDS.never}{" "}
			<Text
				accessibilityRole="link"
				style={styles.policy}
				onPress={() => void Linking.openURL(PRIVACY_URL).catch(() => {})}
			>
				{COUNTING_WORDS.policy}
			</Text>
		</Text>
	</View>
);

/** The question, once it's time for it and until it's answered. */
export const CountingQuestion = () => {
	useI18n();
	const services = useServices();
	const { height } = useWindowDimensions();
	const due = useCountingDue(services);
	const focused = useIsFocused();
	const active = useAppActive();
	const typing = useKeyboardUp();
	const noSheet = useStore(sheetState, (s) => s.showing === null);
	const noSnooze = !useCustomSnoozeOpen();
	const asks = useAsksCounting(
		services.source,
		due && focused && active && !typing && noSheet && noSnooze
	);
	// Gone as you answer, also when the answer couldn't be saved.
	const [answered, setAnswered] = useState(false);
	const answer = (allowed: boolean) => () => {
		setAnswered(true);
		void answerCounting(services.source, noticesOf(services), allowed);
	};
	return (
		<FormDialog
			open={asks && !answered}
			sheet
			tapCloses={false}
			title={COUNTING_WORDS.question}
			note={COUNTING_WORDS.promise}
			onClose={answer(false)}
		>
			<ScrollView style={{ maxHeight: height * 0.5 }} bounces={false}>
				<Sends />
			</ScrollView>
			<View style={styles.answers}>
				<Button label={COUNTING_WORDS.yes} tone="primary" onPress={answer(true)} />
				<Button label={COUNTING_WORDS.no} onPress={answer(false)} />
			</View>
			<Text style={styles.change}>{COUNTING_WORDS.change}</Text>
		</FormDialog>
	);
};

const styles = StyleSheet.create({
	words: { gap: 6 },
	line: { flexDirection: "row", gap: 8, paddingLeft: 6 },
	item: { flex: 1 },
	text: { color: color.mutedForeground, fontSize: size.small, lineHeight: 19 },
	policy: { textDecorationLine: "underline" },
	answers: { gap: 8 },
	change: { color: color.mutedForeground, fontSize: size.meta, textAlign: "center" },
});
