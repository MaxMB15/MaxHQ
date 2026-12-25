// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The end of a turn, as on the desktop: how long it worked, and how many
// files its edit tools edited, which opens to the files with their diffs.
// Some turns end without a summary, such as one you stopped or any of
// Cursor's, so the files then get a line of their own under the turn's last
// item.

import { useI18n } from "@maxhq/shared/i18n";

import { useCallback } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useStore } from "zustand";

import { turnSummaryText } from "@maxhq/shared/agent-view/format";
import { useKept } from "@maxhq/shared/agent-view/kept";
import type { ItemId, TimelineItem } from "@maxhq/shared/bindings";
import { canStop, turnOf } from "@maxhq/shared/composer/send";
import { countsLabel } from "@maxhq/shared/timeline/diff";
import { editedText, type TurnEdits, turnEditsAt } from "@maxhq/shared/timeline/turn-edits";

import { useView } from "../../services";
import { color, size, TOUCH } from "../../theme";
import { ChevronDown, ChevronRight } from "../../ui/glyphs";
import { useFeed } from "./feed-context";
import { Divider } from "./Notices";
import { Counts } from "./PatchView";
import { FileEditRow } from "./ToolRows";
import { turnEditsPref } from "./turn-edits-pref";

// What the turn whose line goes at this row edited, unless the setting hides it.
const useTurnEdits = (id: ItemId): TurnEdits | null => {
	const { store } = useFeed();
	const shown = turnEditsPref.use();
	return useStore(
		store,
		useCallback((s) => (shown ? turnEditsAt(s, id) : null), [shown, id])
	);
};

// The line is thinner than a finger, so it takes taps a little past itself.
const LINE = 22;
const SLOP = (TOUCH - LINE) / 2;

// The line with the files at its end, if the turn edited any.
const TurnLine = ({ edits, text }: { edits: TurnEdits | null; text?: string }) => {
	useI18n();
	const { agent } = useFeed();
	const id = `turn-edits:${agent}:${edits?.key ?? ""}`;
	const [open, setOpen] = useKept(id, false);
	if (!edits) return <Divider icon={null}>{text}</Divider>;
	const files = editedText(edits);
	const Chevron = open ? ChevronDown : ChevronRight;
	return (
		<View style={styles.end}>
			<Divider
				icon={null}
				after={
					<Pressable
						accessibilityRole="button"
						accessibilityState={{ expanded: open }}
						accessibilityLabel={`${files}, ${countsLabel(edits.additions, edits.deletions)}`}
						onPress={() => setOpen(!open)}
						hitSlop={SLOP}
						style={({ pressed }) => [styles.button, pressed ? styles.pressed : null]}
					>
						<Text style={styles.text}>{files}</Text>
						<Counts additions={edits.additions} deletions={edits.deletions} />
						<Chevron size={10} strokeWidth={2.4} color={color.mutedForeground} />
					</Pressable>
				}
			>
				{text}
			</Divider>
			{open ? (
				<View style={styles.files}>
					{edits.files.map(({ edit, edits: each }) => (
						<FileEditRow
							key={edit.path}
							id={`${id}:${edit.path}`}
							status="completed"
							edit={edit}
							edits={each}
							since={null}
						/>
					))}
				</View>
			) : null}
		</View>
	);
};

/**
 * The line that ends a turn. With `told`, the line its steps folded into
 * already says how long it took, and nothing shows when that was all.
 */
export const TurnSummaryRow = ({
	item,
	told,
}: {
	item: Extract<TimelineItem, { kind: "turn_summary" }>;
	told?: boolean;
}) => {
	useI18n();
	const edits = useTurnEdits(item.id);
	const text = turnSummaryText(item, told);
	if (!edits && text === "") return null;
	// Keyed, so what's open is read for the turn once its edits are in.
	return <TurnLine key={edits?.key ?? ""} edits={edits} text={text} />;
};

const OwnLine = ({ edits }: { edits: TurnEdits }) => (
	<View style={styles.own}>
		<TurnLine key={edits.key} edits={edits} />
	</View>
);

// The files' own line, once the agent has stopped working.
const OnceIdle = ({ edits }: { edits: TurnEdits }) => {
	const { agent } = useFeed();
	const working = useView((s) => {
		const activity = s.view.tables.agent.get(agent)?.activity;
		return activity !== undefined && canStop(turnOf(activity));
	});
	return working ? null : <OwnLine edits={edits} />;
};

/** The files a turn without a summary edited, under its last item. Nothing under any other. */
export const TurnEnd = ({ id }: { id: ItemId }) => {
	const edits = useTurnEdits(id);
	if (!edits) return null;
	return edits.ended ? <OwnLine edits={edits} /> : <OnceIdle edits={edits} />;
};

const styles = StyleSheet.create({
	end: { gap: 4 },
	own: { marginTop: 10 },
	files: { gap: 1 },
	button: { minHeight: LINE, flexDirection: "row", alignItems: "center", gap: 6 },
	pressed: { opacity: 0.6 },
	text: { color: color.mutedForeground, fontSize: size.tiny, fontVariant: ["tabular-nums"] },
});
