// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Settings' Privacy card: whether MaxHQ may count this phone, the message
// a yes sends, and the last one that left, word for word.

import { useI18n } from "@maxhq/shared/i18n";

import { StyleSheet, Text, View } from "react-native";

import {
	answerCounting,
	COUNTING_WORDS,
	lastSent,
	useCounting,
	whyOff,
} from "@maxhq/shared/counting/counting";

import { useServices } from "../../services";
import { color, size } from "../../theme";
import { Card, CardRow } from "../../ui/Card";
import { Toggle } from "../../ui/Toggle";
import { noticesOf } from "../inbox/notices";
import { MessageText, PolicyLink } from "./MessageText";

export const PrivacyCard = () => {
	useI18n();
	const services = useServices();
	const counting = useCounting(services.source);
	if (counting === null) return null;
	const off = whyOff(counting);
	return (
		<Card title={COUNTING_WORDS.group}>
			<CardRow
				label={COUNTING_WORDS.setting}
				note={`${off ?? COUNTING_WORDS.about} ${COUNTING_WORDS.never}`}
			>
				{off === null ? (
					<Toggle
						label={COUNTING_WORDS.setting}
						value={counting.allowed === true}
						onChange={(allowed) =>
							void answerCounting(services.source, noticesOf(services), allowed)
						}
					/>
				) : null}
			</CardRow>
			<View style={styles.part}>
				{off === null ? (
					<>
						<Text style={styles.label}>{COUNTING_WORDS.message}</Text>
						<MessageText message={counting.message} />
					</>
				) : null}
				<Text style={styles.label}>{COUNTING_WORDS.last}</Text>
				<Text style={styles.note}>{lastSent(counting)}</Text>
				{counting.last ? <MessageText message={counting.last.message} /> : null}
				<View style={styles.link}>
					<PolicyLink />
				</View>
			</View>
		</Card>
	);
};

const styles = StyleSheet.create({
	part: {
		gap: 6,
		paddingHorizontal: 14,
		paddingVertical: 12,
		borderTopColor: color.border,
		borderTopWidth: StyleSheet.hairlineWidth,
	},
	label: { color: color.foreground, fontSize: size.small },
	note: { color: color.mutedForeground, fontSize: size.meta },
	link: { alignItems: "flex-start", marginLeft: -12 },
});
