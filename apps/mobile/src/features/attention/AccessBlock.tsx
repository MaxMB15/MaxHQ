// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The card an agent's call opens when it needs access it doesn't have, a
// test device or starting an agent, laid out as the desktop's: what it
// wants, what could go wrong, why it asks, the details, and the buttons
// access.ts lays out. The card's title heads the card it sits in.

import { StyleSheet, Text, View } from "react-native";

import type { AccessAsk, AttentionAnswer } from "@maxhq/shared/bindings";

import { color, size } from "../../theme";
import { accessShown } from "./access";
import { AskButtons } from "./AskButtons";
import { Facts } from "./ConsentBlock";

export const AccessBlock = ({
	ask,
	mayChangeAccess,
	busy,
	onSubmit,
}: {
	ask: AccessAsk;
	/** Whether the device takes this phone's gated requests, which Always needs. */
	mayChangeAccess: boolean;
	busy: boolean;
	onSubmit: (answer: AttentionAnswer) => void;
}) => {
	const { card, buttons, held } = accessShown(ask, mayChangeAccess);
	return (
		<View style={styles.block}>
			<Text style={styles.what}>{card.what}</Text>
			<Text style={styles.risk}>{card.risk}</Text>
			<Text style={styles.why}>{card.why}</Text>
			<Facts facts={card.facts} />
			<AskButtons buttons={buttons} held={held} busy={busy} onSubmit={onSubmit} />
		</View>
	);
};

const styles = StyleSheet.create({
	block: { gap: 10 },
	what: { color: color.foregroundStrong, fontSize: size.small, fontWeight: "600" },
	risk: { color: color.foreground, fontSize: size.small },
	why: { color: color.secondaryForeground, fontSize: size.small },
});
