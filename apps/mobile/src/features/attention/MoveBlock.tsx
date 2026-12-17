// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The card of a move an agent asks for, its own or another agent's, laid
// out as the desktop's: what the move does and what becomes of the work in
// its folder, what's short there or to know first, the details, and the
// answers. Always allow and a mode that acts
// without asking need Let this phone do everything, so without it the card
// leaves them off and says why. The card's title heads the card it sits in.

import { useI18n } from "@maxhq/shared/i18n";

import { StyleSheet, Text, View } from "react-native";

import { movePause } from "@maxhq/shared/agent-access/move-card";
import type { AttentionAnswer, MoveAsk, Question } from "@maxhq/shared/bindings";
import { useShownFor } from "@maxhq/shared/lib/shown-for";

import { color, size } from "../../theme";
import { AskButtons } from "./AskButtons";
import { Facts } from "./ConsentBlock";
import { moveShown } from "./move";

export const MoveBlock = ({
	question,
	ask,
	mayChangeAccess,
	busy,
	onSubmit,
}: {
	question: Question;
	ask: MoveAsk;
	/** Whether the device takes this phone's gated requests, which Always allow needs. */
	mayChangeAccess: boolean;
	busy: boolean;
	onSubmit: (answer: AttentionAnswer) => void;
}) => {
	const { t } = useI18n();
	const { card, buttons, held } = moveShown(ask, question, mayChangeAccess);
	const open = useShownFor(movePause(ask));
	return (
		<View style={styles.block}>
			<Text style={styles.what}>{card.what}</Text>
			{card.trust ? <Text style={styles.warning}>{card.trust}</Text> : null}
			{card.work.map((line) => (
				<Text key={line} style={styles.what}>
					{line}
				</Text>
			))}
			{card.wall ? <Text style={styles.what}>{card.wall}</Text> : null}
			{card.warnings.map((line) => (
				<Text key={line} style={styles.warning}>
					{line}
				</Text>
			))}
			{card.notes.map((line) => (
				<Text key={line} style={styles.note}>
					{line}
				</Text>
			))}
			<Facts facts={card.facts} />
			<AskButtons
				buttons={buttons}
				held={held}
				heldNote={ask.always ? undefined : t("This phone can't start it in that mode.")}
				busy={busy || !open}
				onSubmit={onSubmit}
			/>
			{buttons.some((button) => button.key === "always") ? (
				<Text style={styles.note}>
					{buttons.find((button) => button.key === "always")?.description}
				</Text>
			) : null}
		</View>
	);
};

const styles = StyleSheet.create({
	block: { gap: 10 },
	what: { color: color.foreground, fontSize: size.small },
	warning: { color: color.connectingText, fontSize: size.small, fontWeight: "500" },
	note: { color: color.secondaryForeground, fontSize: size.small },
});
