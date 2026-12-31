// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// One agent in the list: its dot, title, where it runs and how long ago it
// last did something, with chips for its run, its memory and what it asks,
// and a mark when its notifications are turned down.

import { useI18n } from "@maxhq/shared/i18n";

import { Pressable, StyleSheet, Text, View } from "react-native";
import { shallow } from "zustand/shallow";

import type { Agent } from "@maxhq/shared/bindings";
import { quietMark } from "@maxhq/shared/notices/quiet";
import { agentLook } from "@maxhq/shared/status/activity";
import { formatAgoShort } from "@maxhq/shared/status/format";
import { toDoText, waitsOnAction } from "@maxhq/shared/actions/actions";
import { toDoOf, waitsQuietly } from "@maxhq/shared/view/badge";
import type { ViewState } from "@maxhq/shared/view/replica";
import { chipOf } from "@maxhq/shared/workflow/select";

import { useView, useViewKept } from "../../services";
import { color, radius, size } from "../../theme";
import { ActivityDot } from "../../ui/Dot";
import { BellOff, CircleCheck } from "../../ui/glyphs";
import { Pill } from "../../ui/Pill";
import { type SwipeAction, SwipeRow } from "../../ui/SwipeRow";
import { usePromptTones } from "../attention/prompt-prefs";
import { chipLook } from "../agent/limits";
import { MacTag } from "../macs/MacTag";
import { RowRunChip, useOpenRun } from "../workflow/RunChips";
import { loudRow, phoneRowMeta, rowStatus, rowSubtitle, spokenRow, spokenRowActions } from "./rows";
import { ROW, rowLook } from "./row-look";

/** How long ago an agent last did something, read on its own as the list's view leaves it out. */
export const LastActive = ({ agent, now }: { agent: Agent; now: number }) => {
	const ago = useView(({ view }) =>
		formatAgoShort((view.tables.agent.get(agent.id) ?? agent).last_activity_at, now)
	);
	return <Text style={rowLook.meta}>{ago}</Text>;
};

/** An agent's row, which slides for its actions, or picks the agent while selecting. */
export const AgentRow = ({
	agent,
	level,
	place,
	tag,
	actions,
	onOpen,
	onMore,
	picked,
	onPick,
	view,
	now,
}: {
	agent: Agent;
	level: number;
	place: string;
	/** The short name of the agent's Mac, while several Macs show together. */
	tag: string | null;
	actions: readonly SwipeAction[];
	onOpen: (agent: Agent) => void;
	onMore: () => void;
	/** Whether the row is picked while selecting, or null when not selecting. */
	picked: boolean | null;
	onPick: () => void;
	view: ViewState;
	now: number;
}) => {
	const { t } = useI18n();

	const look = agentLook(agent, now);
	// Its "4m" moves on as the agent works, which the view the list reads leaves out.
	const meta = useViewKept(
		(live) => phoneRowMeta(live, live.tables.agent.get(agent.id) ?? agent, now),
		shallow
	);
	// The actions it asked of you that you haven't put off, as the desktop's
	// To do chip counts them, beside its spinner while it works on.
	const toDo = toDoOf(view, agent, now).length;
	const onAction = waitsOnAction(view, agent);
	// What it waits on you dismissed, so the row only says so quietly.
	const dismissed = waitsQuietly(view, agent, now);
	const quiet = quietMark(view, agent);
	const tones = usePromptTones();
	// A lead's latest run, as a chip that opens it, unless selecting.
	const chip = picked === null ? chipOf(view, agent.id) : null;
	// What the agent uses, past 1 GB, while memory grows, or while it's busy.
	const usage = chipLook(agent.usage);
	const openRun = useOpenRun();
	const spoken = useViewKept(
		(live) => spokenRow(live, live.tables.agent.get(agent.id) ?? agent, now, place, tag),
		Object.is
	);
	const content = (
		<View style={[styles.row, { paddingLeft: 10 + level * 16 }]}>
			{picked === null ? null : picked ? (
				<CircleCheck size={18} strokeWidth={1.9} color={color.primary} />
			) : (
				<View style={styles.ring} />
			)}
			<ActivityDot look={look} />
			<View style={rowLook.text}>
				<Text style={[rowLook.title, !loudRow(look) && styles.quiet]} numberOfLines={1}>
					{agent.title}
				</Text>
				<Text style={styles.sub} numberOfLines={1}>
					{rowSubtitle(agent.vendor, place, look, rowStatus(agent, now))}
				</Text>
			</View>
			{quiet ? (
				<BellOff
					size={13}
					strokeWidth={2}
					color={color.subtleForeground}
					accessibilityLabel={quiet.spoken}
				/>
			) : null}
			{tag ? <MacTag name={tag} /> : null}
			{chip ? <RowRunChip chip={chip} /> : null}
			{usage ? <Pill label={usage.text} tone={usage.hot ? "warn" : "plain"} /> : null}
			{toDo > 0 ? (
				<Pill label={toDoText(toDo)} accent={dismissed ? undefined : tones.action} />
			) : null}
			{meta.kind === "input" && !onAction ? (
				<Pill label={t("Input")} accent={dismissed ? undefined : tones.question} />
			) : meta.kind === "input" ? null : (
				<Text
					style={[
						rowLook.meta,
						meta.kind === "asleep" && styles.asleep,
						meta.kind === "update" && styles.update,
					]}
				>
					{meta.text}
				</Text>
			)}
		</View>
	);
	// Selecting, a tap picks the row and a swipe does nothing.
	if (picked !== null) {
		return (
			<Pressable
				accessibilityRole="checkbox"
				accessibilityState={{ checked: picked }}
				accessibilityLabel={spoken}
				onPress={onPick}
				style={({ pressed }) => [styles.pick, pressed && rowLook.pressed]}
			>
				{content}
			</Pressable>
		);
	}
	return (
		<SwipeRow
			actions={actions}
			spoken={spokenRowActions(chip, openRun)}
			onPress={() => onOpen(agent)}
			onLongPress={onMore}
			label={spoken}
		>
			{content}
		</SwipeRow>
	);
};

const styles = StyleSheet.create({
	pick: { borderRadius: radius.sm },
	ring: {
		width: 18,
		height: 18,
		borderRadius: 9,
		borderWidth: 1.5,
		borderColor: color.mutedForeground,
	},
	row: { minHeight: ROW, flexDirection: "row", alignItems: "center", gap: 10, paddingRight: 8 },
	quiet: { color: color.terminal },
	sub: { color: color.mutedForeground, fontSize: size.meta },
	asleep: { color: color.subtleForeground },
	update: { color: color.primary, fontWeight: "600" },
});
