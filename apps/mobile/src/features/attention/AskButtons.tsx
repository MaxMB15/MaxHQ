// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The buttons of a card that asks for access, a reach card or an access
// card, and the note when the card leaves Always off for want of the
// phone's switch. Time limit opens its sheet, and the time picked there
// answers the card.

import { useI18n } from "@maxhq/shared/i18n";

import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import type { AttentionAnswer } from "@maxhq/shared/bindings";

import { color, size } from "../../theme";
import { Button } from "../../ui/Button";
import { NeedsSwitch } from "../phone/everything";
import type { AskButton } from "./reach";
import { TimeLimitSheet } from "./TimeLimitSheet";

export const AskButtons = ({
	buttons,
	held,
	heldNote,
	busy,
	onSubmit,
}: {
	buttons: readonly AskButton[];
	/** Whether the card left Always off for want of the phone's switch. */
	held: boolean;
	/** What it can't do without the switch, when it isn't lasting access. */
	heldNote?: string;
	busy: boolean;
	onSubmit: (answer: AttentionAnswer) => void;
}) => {
	const { t } = useI18n();
	// The Time limit option's line while its sheet is open.
	const [timing, setTiming] = useState<string | null>(null);
	return (
		<>
			<View style={styles.buttons}>
				{buttons.map((button) => (
					<Button
						key={button.key}
						label={button.label}
						tone={button.tone}
						hint={button.description}
						grow={1}
						disabled={busy}
						onPress={() =>
							button.answer ? onSubmit(button.answer) : setTiming(button.description)
						}
					/>
				))}
			</View>
			{held ? (
				<View>
					<Text style={styles.note}>
						{heldNote ?? t("This phone can't give lasting access.")}
					</Text>
					<NeedsSwitch />
				</View>
			) : null}
			<TimeLimitSheet
				what={timing}
				onCancel={() => setTiming(null)}
				onAllow={(answer) => {
					setTiming(null);
					onSubmit(answer);
				}}
			/>
		</>
	);
};

const styles = StyleSheet.create({
	buttons: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
	note: { color: color.connectingText, fontSize: size.small, fontWeight: "500" },
});
