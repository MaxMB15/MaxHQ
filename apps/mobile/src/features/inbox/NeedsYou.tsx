// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The box at the top of the list with the agents waiting on you.

import { useI18n, formatNumber } from "@maxhq/shared/i18n";

import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import type { Agent, AttentionId, Timestamp } from "@maxhq/shared/bindings";
import { formatClock } from "@maxhq/shared/status/format";
import { type NeedsYouItem } from "@maxhq/shared/view/select";

import { color, radius, size, tint } from "../../theme";
import { ActivityDot } from "../../ui/Dot";
import { ClipboardCheck } from "../../ui/glyphs";
import { Chevron } from "../../ui/Icon";
import { ActionEventCard } from "../attention/ActionCard";
import { AttentionCard } from "../attention/AttentionCard";
import { promptOfEvent } from "../attention/prompt";
import { usePromptTones } from "../attention/prompt-prefs";
import { MacTag } from "../macs/MacTag";
import { LastActive } from "./AgentRow";
import { DismissButton } from "./DismissButton";
import { ROW, rowLook } from "./row-look";

/**
 * The green box of agents waiting on you, each with its prompt when the
 * view has it: the questions first, then each action an agent asked you to
 * do, and last a Later line that opens the actions you put off.
 */
export const NeedsYou = ({
	items,
	later,
	placeOf,
	tagOf,
	onOpen,
	onDismiss,
	now,
}: {
	items: readonly NeedsYouItem[];
	later: readonly NeedsYouItem[];
	placeOf: (agent: Agent) => string;
	tagOf: (agent: Agent) => string | null;
	onOpen: (agent: Agent, attention?: AttentionId) => void;
	/** Dismisses what an agent asked up to a time, or null where its device can't keep that. */
	onDismiss: (agent: Agent, through: Timestamp) => (() => void) | null;
	now: number;
}) => {
	const { t } = useI18n();
	const [laterOpen, setLaterOpen] = useState(false);
	const tones = usePromptTones();
	// Each action counts, as each gets its own card.
	const count = items.reduce((sum, item) => sum + Math.max(1, item.actions.length), 0);
	return (
		<View style={styles.needs} accessibilityLabel={t("Needs you")}>
			<View style={styles.needsHead}>
				<Text accessibilityRole="header" style={styles.needsTitle}>
					{t("Needs you")}
				</Text>
				{count > 0 ? (
					<View style={styles.needsCount}>
						<Text style={styles.needsCountText}>{formatNumber(count)}</Text>
					</View>
				) : null}
			</View>
			{items.map(({ agent, attention, kind, actions, through }) => {
				const tag = tagOf(agent);
				const endOf = (until: Timestamp) => {
					const dismiss = onDismiss(agent, until);
					return dismiss ? <DismissButton onPress={dismiss} /> : undefined;
				};
				if (kind === "action") {
					return actions.map((event) => (
						<ActionEventCard
							key={event.id}
							event={event}
							agent={agent.id}
							vendor={agent.vendor}
							title={agent.title}
							tag={tag ? <MacTag name={tag} /> : undefined}
							end={endOf(event.created_at)}
							onOpen={() => onOpen(agent, event.id)}
						/>
					));
				}
				return attention ? (
					<AttentionCard
						// Its next request gets a card of its own, not one that says Sent.
						key={attention.id}
						prompt={promptOfEvent(attention)}
						vendor={agent.vendor}
						title={agent.title}
						place={placeOf(agent)}
						tag={tag ? <MacTag name={tag} /> : undefined}
						end={endOf(through)}
						onOpen={() => onOpen(agent)}
						readOnly={agent.control === "observed"}
					/>
				) : (
					<Pressable
						key={agent.id}
						accessibilityRole="link"
						onPress={() => onOpen(agent)}
						style={({ pressed }) => [styles.ask, pressed && rowLook.pressed]}
					>
						<ActivityDot
							look="needs_input"
							surface={tint(color.ready, 0.07)}
							decorative
						/>
						<View style={rowLook.text}>
							<Text style={rowLook.title} numberOfLines={1}>
								{agent.title}
							</Text>
							<Text style={styles.askSub} numberOfLines={1}>
								{t("Waiting on you, on {{device}}", { device: placeOf(agent) })}
							</Text>
						</View>
						{tag ? <MacTag name={tag} /> : null}
						<LastActive agent={agent} now={now} />
						{endOf(through)}
					</Pressable>
				);
			})}
			{later.length > 0 ? (
				<Pressable
					accessibilityRole="button"
					accessibilityState={{ expanded: laterOpen }}
					onPress={() => setLaterOpen((open) => !open)}
					style={({ pressed }) => [styles.laterLine, pressed && rowLook.pressed]}
				>
					<Chevron dir={laterOpen ? "down" : "right"} size={11} />
					<Text style={styles.laterLabel}>{t("Later")}</Text>
					<Text style={rowLook.count}>
						{formatNumber(later.reduce((sum, item) => sum + item.actions.length, 0))}
					</Text>
				</Pressable>
			) : null}
			{laterOpen
				? later.flatMap(({ agent, actions }) =>
						actions.map((event) => (
							<Pressable
								key={event.id}
								accessibilityRole="link"
								onPress={() => onOpen(agent, event.id)}
								style={({ pressed }) => [styles.ask, pressed && rowLook.pressed]}
							>
								<ClipboardCheck
									size={14}
									color={tones.action.accent}
									strokeWidth={2}
								/>
								<View style={rowLook.text}>
									<Text style={rowLook.title} numberOfLines={1}>
										{event.summary}
									</Text>
									<Text style={styles.laterSub} numberOfLines={1}>
										{agent.title}
									</Text>
								</View>
								{event.action?.clock.later_until != null ? (
									<Text style={rowLook.meta}>
										{t("Until {{time}}", {
											time: formatClock(event.action.clock.later_until),
										})}
									</Text>
								) : null}
							</Pressable>
						))
					)
				: null}
		</View>
	);
};

const styles = StyleSheet.create({
	needs: {
		marginBottom: 8,
		padding: 6,
		gap: 4,
		borderRadius: 10,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: tint(color.ready, 0.22),
		backgroundColor: tint(color.ready, 0.07),
	},
	needsHead: {
		flexDirection: "row",
		alignItems: "center",
		gap: 6,
		paddingHorizontal: 6,
		paddingVertical: 3,
	},
	needsTitle: { color: color.readyText, fontSize: size.meta, fontWeight: "600" },
	needsCount: {
		minWidth: 16,
		height: 16,
		paddingHorizontal: 4,
		borderRadius: 8,
		backgroundColor: tint(color.ready, 0.18),
		alignItems: "center",
		justifyContent: "center",
	},
	needsCountText: { color: color.readyText, fontSize: size.pill, fontWeight: "600" },
	ask: {
		minHeight: ROW,
		flexDirection: "row",
		alignItems: "center",
		gap: 10,
		paddingLeft: 10,
		paddingRight: 8,
		borderRadius: radius.sm,
	},
	askSub: { color: color.readyText, fontSize: size.meta },
	laterLine: {
		minHeight: 32,
		flexDirection: "row",
		alignItems: "center",
		gap: 6,
		paddingHorizontal: 8,
		borderRadius: radius.sm,
	},
	laterLabel: { color: color.mutedForeground, fontSize: size.meta, fontWeight: "500" },
	laterSub: { color: color.mutedForeground, fontSize: size.meta },
});
