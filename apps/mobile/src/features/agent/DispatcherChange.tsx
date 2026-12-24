// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A change the dispatcher made without asking, such as "Renamed Fix login to
// Auth fix", or an agent or a task it started, with its Undo, as the
// desktop's card has it. Undo goes off once `maxd` restarts or something
// else changed the same thing, and `maxd` checks again when you press it.

import { useI18n } from "@maxhq/shared/i18n";

import { StyleSheet, Text, View } from "react-native";

import { useKept } from "@maxhq/shared/agent-view/kept";
import { type ActionItem, actionCard } from "@maxhq/shared/dispatch/action";
import { type StepItem, stepCard } from "@maxhq/shared/dispatch/plan";

import { useServices, useView } from "../../services";
import { color, radius, size } from "../../theme";
import { Button } from "../../ui/Button";
import { Check } from "../../ui/glyphs";
import { NoteLine, useAction } from "../devices/section";

/** The card for a change the dispatcher made at once, with Undo while it can still be undone. */
export const DispatcherChange = ({ item }: { item: ActionItem | StepItem }) => {
	const { t } = useI18n();
	const { source } = useServices();
	const view = useView((s) => s.view);
	const card = item.kind === "dispatcher_action" ? actionCard(view, item) : stepCard(view, item);
	const { busy, note, run } = useAction();
	const [undone, setUndone] = useKept(`undone:${item.id}`, false);
	const undo = async () => {
		const { home } = card;
		const key = item.undo;
		if (home === null || key === null) return;
		if (await run(null, () => source.undoDispatcherAction(home, key))) setUndone(true);
	};
	return (
		<View style={styles.card}>
			<View style={styles.mark}>
				<Check size={14} strokeWidth={1.9} color={color.mutedForeground} />
			</View>
			<View style={styles.words}>
				<Text selectable style={styles.line}>
					{card.line}
				</Text>
				{card.elsewhere ? (
					<Text style={styles.where}>
						{t("On {{device}}", { device: card.elsewhere })}
					</Text>
				) : null}
				<NoteLine note={note} />
			</View>
			{undone ? (
				<Text style={[styles.where, styles.mark]}>{t("Undone")}</Text>
			) : card.undo ? (
				<Button
					label={t("Undo")}
					hint={
						card.undo === "gone" ? t("This change can't be undone any more") : undefined
					}
					small
					disabled={card.undo === "gone" || busy}
					onPress={() => void undo()}
				/>
			) : null}
		</View>
	);
};

const styles = StyleSheet.create({
	card: {
		flexDirection: "row",
		alignItems: "flex-start",
		gap: 10,
		paddingHorizontal: 12,
		paddingVertical: 8,
		borderRadius: radius.lg,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: color.border,
	},
	mark: { marginTop: 3 },
	words: { flex: 1, minWidth: 0, gap: 2 },
	line: { color: color.foreground, fontSize: 12.5, lineHeight: 19 },
	where: { color: color.mutedForeground, fontSize: size.tiny },
});
