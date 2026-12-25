// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// An agent's feed with its finished turns folded, as the desktop folds them
// and as this phone's setting says: the rows, how each is drawn, and the
// line a turn's steps fold into, which opens on a tap.

import { useI18n } from "@maxhq/shared/i18n";

import { type ReactElement, useCallback, useMemo } from "react";
import { Pressable, StyleSheet, Text } from "react-native";
import type { StoreApi } from "zustand/vanilla";

import { foldWords } from "@maxhq/shared/agent-view/format";
import { type Folding, useFolding } from "@maxhq/shared/timeline/folding";
import type { Fold } from "@maxhq/shared/timeline/folds";
import { type FeedRow, feedRows } from "@maxhq/shared/timeline/output";
import type { TimelineStore } from "@maxhq/shared/timeline/store";

import { color, radius } from "../../theme";
import { ChevronDown, ChevronRight, ListCollapse } from "../../ui/glyphs";
import { FeedItem } from "./FeedRow";
import type { FeedGoal } from "./find";
import { stepsPref } from "./steps-pref";

/**
 * The feed's rows and its folds. They change only when an item comes or
 * goes or a turn folds, not as text streams in. `resting` says the agent's
 * last turn is over.
 */
export const useFoldedFeed = (
	store: TimelineStore,
	resting: boolean
): { readonly rows: FeedRow[]; readonly folding: Folding } => {
	const { folded, folding } = useFolding(store, stepsPref.use(), resting);
	const rows = useMemo(() => feedRows(store.getState(), undefined, folded), [store, folded]);
	return { rows, folding };
};

/** A finished turn's steps, as one line. */
const TurnFold = ({ fold, gap, onPress }: { fold: Fold; gap: number; onPress: () => void }) => {
	useI18n();
	const { line, failed } = foldWords(fold);
	const Chevron = fold.open ? ChevronDown : ChevronRight;
	return (
		<Pressable
			accessibilityRole="button"
			accessibilityState={{ expanded: fold.open }}
			onPress={onPress}
			hitSlop={7}
			style={({ pressed }) => [styles.row, { marginTop: gap }, pressed && styles.pressed]}
		>
			<ListCollapse size={14} strokeWidth={1.9} color={color.mutedForeground} />
			<Text style={styles.line} numberOfLines={1}>
				{line}
				{failed ? <Text style={styles.failed}>{` · ${failed}`}</Text> : null}
			</Text>
			<Chevron size={10} strokeWidth={2.4} color={color.mutedForeground} />
		</Pressable>
	);
};

/**
 * Draws a row of the feed. Opening a fold calls `stop`, so what it shows
 * goes under its line rather than pushing that off the screen.
 */
export const useFeedItem = (
	goal: StoreApi<FeedGoal>,
	folding: Folding,
	stop: () => void
): ((info: { item: FeedRow }) => ReactElement) =>
	useCallback(
		({ item: row }) =>
			row.fold ? (
				<TurnFold
					fold={row.fold}
					gap={row.gap}
					onPress={() => {
						stop();
						folding.toggle(row.fold!.key);
					}}
				/>
			) : (
				<FeedItem id={row.id} gap={row.gap} goal={goal} told={row.told} end={row.end} />
			),
		[goal, folding, stop]
	);

const styles = StyleSheet.create({
	row: {
		minHeight: 30,
		alignSelf: "flex-start",
		flexDirection: "row",
		alignItems: "center",
		gap: 8,
		paddingLeft: 6,
		paddingRight: 8,
		borderRadius: radius.md,
	},
	pressed: { backgroundColor: color.accent },
	line: {
		flexShrink: 1,
		color: color.mutedForeground,
		fontSize: 12.5,
		fontVariant: ["tabular-nums"],
	},
	failed: { color: color.errorText },
});
