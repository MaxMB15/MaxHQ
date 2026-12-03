// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The card an agent's call opens when it reaches past its grant, laid out
// as the desktop's: what the caller reaches now and what could go wrong,
// the message it would send, whether you named the target, warned harder
// when you never did, the details, and the buttons reach.ts lays out.

import { useI18n } from "@maxhq/shared/i18n";

import { StyleSheet, Text, View } from "react-native";

import type { AttentionAnswer, Question, ReachAsk } from "@maxhq/shared/bindings";

import { color, font, radius, size } from "../../theme";
import { Button } from "../../ui/Button";
import { NeedsSwitch } from "../phone/everything";
import { Facts } from "./ConsentBlock";
import { reachShown } from "./reach";

export const ReachBlock = ({
	question,
	ask,
	lasting,
	busy,
	onSubmit,
}: {
	question: Question;
	ask: ReachAsk;
	/** Whether the device takes this phone's gated requests, which Always needs. */
	lasting: boolean;
	busy: boolean;
	onSubmit: (answer: AttentionAnswer) => void;
}) => {
	const { t } = useI18n();
	const { card, buttons, held } = reachShown(question, ask, lasting);
	return (
		<View style={styles.block}>
			<Text style={styles.risk}>{card.risk}</Text>
			{card.message ? (
				<View style={styles.quote}>
					<Text style={styles.heading}>{t("The message it would send")}</Text>
					<Text style={styles.message} selectable>
						{card.message}
					</Text>
				</View>
			) : null}
			<Text style={card.strong ? styles.strong : styles.named}>{card.named}</Text>
			<Facts facts={card.facts} />
			<View style={styles.buttons}>
				{buttons.map((button) => (
					<Button
						key={button.key}
						label={button.label}
						tone={button.tone}
						hint={button.description}
						grow={1}
						disabled={busy}
						onPress={() => onSubmit(button.answer)}
					/>
				))}
			</View>
			{held ? (
				<View>
					<Text style={styles.note}>{t("This phone can't give lasting access.")}</Text>
					<NeedsSwitch />
				</View>
			) : null}
		</View>
	);
};

const styles = StyleSheet.create({
	block: { gap: 10 },
	risk: { color: color.foreground, fontSize: size.small },
	quote: {
		gap: 4,
		paddingHorizontal: 10,
		paddingVertical: 8,
		borderRadius: radius.sm,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: color.border,
		backgroundColor: color.background,
	},
	heading: { color: color.mutedForeground, fontSize: size.tiny, fontWeight: "600" },
	message: { color: color.foreground, fontFamily: font.mono, fontSize: size.meta },
	named: { color: color.secondaryForeground, fontSize: size.small },
	strong: { color: color.errorText, fontSize: size.small, fontWeight: "600" },
	buttons: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
	note: { color: color.connectingText, fontSize: size.small, fontWeight: "500" },
});
