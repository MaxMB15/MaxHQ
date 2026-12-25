// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What the agents this one started wait on you for, over its composer as on
// the desktop: one of their own cards at a time, under a line that says
// whose it is and goes to the next. It folds into that line until another
// agent asks, and while this agent waits on you itself there's only a line.

import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import type { ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useStore } from "zustand";

import type { AgentId } from "@maxhq/shared/bindings";
import { useI18n } from "@maxhq/shared/i18n";
import { useShownFor } from "@maxhq/shared/lib/shown-for";
import { showHidden } from "@maxhq/shared/status/format";
import { cardFor } from "@maxhq/shared/timeline/output";
import { useTimeline } from "@maxhq/shared/timeline/use-timeline";
import { agentDeviceName } from "@maxhq/shared/view/select";
import {
	ASK_PAUSE_MS,
	askPlace,
	asksLine,
	type StartedAsk,
	type StartedAsks as Asks,
	useStartedAsks,
} from "@maxhq/shared/view/started-asks";

import type { Screens } from "../../navigation";
import { useServices, useSteadyView, useView } from "../../services";
import { color, radius, size, TOUCH } from "../../theme";
import { BannerBar } from "../../ui/BannerCard";
import { Chevron } from "../../ui/Icon";
import { EventCard } from "../attention/EventCard";
import { FeedProvider } from "./feed-context";
import { FeedItem } from "./FeedRow";

const HEIGHT = 32;

/** Holds a card that answers for its first moment, however late it comes. */
const Paused = ({ children }: { children: ReactNode }) => (
	<View pointerEvents={useShownFor(ASK_PAUSE_MS) ? "auto" : "none"}>{children}</View>
);

/** The card itself, from the agent's own feed. Its prompt's words show until that's here. */
const Card = ({ agent, event }: StartedAsk) => {
	const { source } = useServices();
	const timeline = useTimeline(source, agent.id);
	const item = useStore(timeline.store, (s) => cardFor(s, event.id));
	const loading = useStore(timeline.store, (s) => s.status === "loading");
	const device = useView((s) => agentDeviceName(s.view, agent.id));
	if (loading && !item && !event.away)
		return <Text style={styles.summary}>{showHidden(event.summary)}</Text>;
	return (
		<Paused key={item?.id}>
			{item ? (
				<FeedProvider agent={agent} device={device} store={timeline.store}>
					<FeedItem id={item.id} gap={0} />
				</FeedProvider>
			) : (
				<EventCard event={event} agent={agent} place={device} />
			)}
		</Paused>
	);
};

/** A square button of the line over the card. */
const Step = ({
	label,
	disabled = false,
	expanded,
	onPress,
	children,
}: {
	label: string;
	disabled?: boolean;
	expanded?: boolean;
	onPress: () => void;
	children: ReactNode;
}) => (
	<Pressable
		accessibilityRole="button"
		accessibilityLabel={label}
		accessibilityState={{ disabled, expanded }}
		disabled={disabled}
		onPress={onPress}
		hitSlop={{ top: (TOUCH - HEIGHT) / 2, bottom: (TOUCH - HEIGHT) / 2 }}
		style={({ pressed }) => [
			styles.step,
			pressed && styles.pressed,
			disabled && styles.disabled,
		]}
	>
		{children}
	</Pressable>
);

const Shown = ({ agent, event, asks, at }: StartedAsk & { asks: Asks; at: number }) => {
	const { t } = useI18n();
	const navigation = useNavigation<NativeStackNavigationProp<Screens>>();
	const total = asks.asks.length;
	return (
		<>
			<View style={styles.head}>
				<Pressable
					accessibilityRole="link"
					accessibilityHint={t("Opens the agent")}
					onPress={() =>
						navigation.push("Agent", { agent: agent.id, attention: event.id })
					}
					hitSlop={{ top: (TOUCH - HEIGHT) / 2, bottom: (TOUCH - HEIGHT) / 2 }}
					style={({ pressed }) => [styles.name, pressed && styles.pressed]}
				>
					<Text numberOfLines={1} style={styles.title}>
						{agent.title}
					</Text>
				</Pressable>
				{total > 1 ? (
					<>
						<Step
							label={t("Previous request")}
							disabled={at === 0}
							onPress={() => asks.go(at - 1)}
						>
							<Chevron dir="left" />
						</Step>
						<Text style={styles.place}>{askPlace(at, total)}</Text>
						<Step
							label={t("Next request")}
							disabled={at === total - 1}
							onPress={() => asks.go(at + 1)}
						>
							<Chevron dir="right" />
						</Step>
					</>
				) : null}
				<Step label={t("Hide until another agent asks")} expanded onPress={asks.fold}>
					<Chevron dir="up" />
				</Step>
			</View>
			{/* Each its own card, so what you typed or pressed never carries over to the next. */}
			<Card key={event.id} agent={agent} event={event} />
		</>
	);
};

/** The prompts of the agents `lead` started, or nothing while none waits. */
export const StartedAsks = ({ lead }: { lead: AgentId }) => {
	useI18n();
	const asks = useStartedAsks(useSteadyView(), lead);
	const { index, held } = asks;
	const shown = index === null ? undefined : asks.asks[index];
	if (asks.asks.length === 0) return null;
	return (
		<BannerBar>
			{shown && index !== null ? (
				<Shown {...shown} asks={asks} at={index} />
			) : (
				<Pressable
					accessibilityRole={held ? "text" : "button"}
					accessibilityState={held ? undefined : { expanded: false }}
					disabled={held}
					onPress={asks.open}
					style={({ pressed }) => [styles.line, pressed && styles.pressed]}
				>
					<Text numberOfLines={held ? 2 : 1} style={styles.lineText}>
						{asksLine(asks)}
					</Text>
					{held ? null : <Chevron dir="down" />}
				</Pressable>
			)}
		</BannerBar>
	);
};

const styles = StyleSheet.create({
	head: { minHeight: HEIGHT, flexDirection: "row", alignItems: "center", gap: 2 },
	name: {
		flex: 1,
		minWidth: 0,
		height: HEIGHT,
		justifyContent: "center",
		borderRadius: radius.sm,
	},
	title: { color: color.foregroundStrong, fontSize: size.small, fontWeight: "600" },
	step: {
		width: HEIGHT,
		height: HEIGHT,
		alignItems: "center",
		justifyContent: "center",
		borderRadius: radius.sm,
	},
	place: { color: color.mutedForeground, fontSize: size.meta, fontVariant: ["tabular-nums"] },
	summary: { color: color.foreground, fontSize: size.small },
	line: {
		minHeight: TOUCH,
		flexDirection: "row",
		alignItems: "center",
		gap: 8,
		paddingHorizontal: 12,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: color.input,
		borderRadius: radius.lg,
		backgroundColor: color.card,
	},
	lineText: { flex: 1, color: color.secondaryForeground, fontSize: size.meta },
	pressed: { backgroundColor: color.accent },
	disabled: { opacity: 0.4 },
});
