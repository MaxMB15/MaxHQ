// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The quieter items: errors, compaction, a stopped turn, a fresh session,
// notices from the CLI, a move to another vendor, where a fork starts, where
// you took the agent back, and anything MaxHQ doesn't know how to show yet.

import { useI18n } from "@maxhq/shared/i18n";

import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import type { ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import {
	forkLine,
	forkNote,
	handoffEnd,
	handoffTitle,
	isOpen,
	newSessionLine,
} from "@maxhq/shared/agent-view/format";
import {
	finishRewind,
	openRewound,
	REWIND_WORDS,
	undoRewind,
	useRewindLine,
} from "@maxhq/shared/agent-view/rewind";
import { canFinish, FILES_WORDS } from "@maxhq/shared/agent-view/rewind-files";
import { rewindNote, rewindTitle } from "@maxhq/shared/agent-view/rewind-words";
import { routedLine } from "@maxhq/shared/agent-view/route";
import type { TimelineItem, Vendor } from "@maxhq/shared/bindings";
import { quoteInbox } from "@maxhq/shared/pills/quote-inbox";
import { formatTokens } from "@maxhq/shared/status/format";
import { modelName } from "@maxhq/shared/view/select";

import type { Screens } from "../../navigation";
import { useServices, useView } from "../../services";
import { color, font, radius, size, tint, TOUCH } from "../../theme";
import { Button } from "../../ui/Button";
import { Spinner } from "../../ui/Dot";
import {
	ArrowRightLeft,
	CircleAlert,
	CircleStop,
	History,
	Info,
	ListOrdered,
	RotateCcw,
	Shrink,
	Split,
	TriangleAlert,
} from "../../ui/glyphs";
import { useAgentDevice } from "../changes/use-changes";
import { NeedsSwitch, useLetsPhone } from "../phone/everything";
import { useFeed } from "./feed-context";
import { useOpenMade } from "./open-made";
import { SignInAgain } from "./SignInAgain";

type ItemOf<K extends TimelineItem["kind"]> = Extract<TimelineItem, { kind: K }>;

const SMALL = { size: 12, strokeWidth: 1.9, color: color.mutedForeground } as const;

/** Something that went wrong. */
export const ErrorRow = ({ item }: { item: ItemOf<"error"> }) => {
	const { t } = useI18n();
	return (
		<View style={styles.error}>
			<View style={styles.mark}>
				<CircleAlert size={14} strokeWidth={1.9} color={color.destructive} />
			</View>
			<View style={styles.errorWords}>
				<Text selectable style={styles.errorText}>
					{item.message}
				</Text>
				{item.sign_in ? <SignInAgain account={item.sign_in} /> : null}
			</View>
			{item.retrying ? (
				<View style={styles.retrying}>
					<Spinner size={10} tone={color.destructive} />
					<Text style={styles.retryingText}>{t("Retrying")}</Text>
				</View>
			) : null}
		</View>
	);
};

/** A line across the column with a few words in the middle. */
export const Divider = ({
	icon,
	after,
	children,
}: {
	icon: ReactNode;
	/** What follows the words, such as a button, on a line of its own where they don't fit. */
	after?: ReactNode;
	children?: ReactNode;
}) => {
	return (
		<View style={styles.divider}>
			<View style={styles.rule} />
			<View style={styles.dividerMiddle}>
				{icon}
				{children ? <Text style={styles.dividerText}>{children}</Text> : null}
				{after}
			</View>
			<View style={styles.rule} />
		</View>
	);
};

/** The CLI shrinking the conversation to fit. */
export const CompactionRow = ({ item }: { item: ItemOf<"compaction"> }) => {
	const { t } = useI18n();
	return (
		<Divider icon={isOpen(item.status) ? <Spinner size={10} /> : <Shrink {...SMALL} />}>
			{isOpen(item.status)
				? t("Compacting the conversation")
				: item.before_tokens !== null && item.after_tokens !== null
					? t("Compacted the conversation, {{before}} to {{after}} tokens", {
							before: formatTokens(item.before_tokens),
							after: formatTokens(item.after_tokens),
						})
					: t("Compacted the conversation")}
		</Divider>
	);
};

/** A turn you stopped. */
export const InterruptedRow = () => {
	const { t } = useI18n();
	return <Divider icon={<CircleStop {...SMALL} />}>{t("You stopped this turn")}</Divider>;
};

/** Where a task's run started the agent on a fresh session. */
export const NewSessionRow = () => {
	useI18n();
	return <Divider icon={<RotateCcw {...SMALL} />}>{newSessionLine()}</Divider>;
};

/** A message from the CLI or maxd. */
export const NoticeRow = ({ item }: { item: ItemOf<"notice"> }) => {
	const warning = item.level === "warning";
	return (
		<View style={styles.notice}>
			<View style={styles.mark}>
				{warning ? (
					<TriangleAlert size={14} strokeWidth={1.9} color={color.busy} />
				) : (
					<Info size={14} strokeWidth={1.9} color={color.mutedForeground} />
				)}
			</View>
			<Text selectable style={[styles.noticeText, warning ? styles.warning : null]}>
				{item.message}
			</Text>
		</View>
	);
};

// One end of a move, with the model by its label.
const HandoffEnd = ({ vendor, model }: { vendor: Vendor; model: string | null }) => {
	const name = useView((s) => (model ? modelName(s.view, vendor, model) : null));
	return <Text style={styles.handoffEnd}>{handoffEnd(vendor, name)}</Text>;
};

/**
 * Where the agent moved to another vendor. It waits until the next message
 * carries the conversation over.
 */
export const HandoffRow = ({ item }: { item: ItemOf<"handoff"> }) => {
	return (
		<Divider icon={<ArrowRightLeft {...SMALL} />}>
			{handoffTitle(item.status)}{" "}
			<HandoffEnd vendor={item.from_vendor} model={item.from_model} />
			{" → "}
			<HandoffEnd vendor={item.to_vendor} model={item.to_model} />
		</Divider>
	);
};

/** Where the agent moved along its priority list, and why. */
export const RoutedRow = ({ item }: { item: ItemOf<"routed"> }) => {
	useI18n();
	const line = useView((s) => routedLine(item, s.view));
	return (
		<View style={styles.notice}>
			<View style={styles.mark}>
				<ListOrdered size={14} strokeWidth={1.9} color={color.mutedForeground} />
			</View>
			<Text selectable style={styles.noticeText}>
				{line}
			</Text>
		</View>
	);
};

// The line is thinner than a finger, so it takes taps a little past itself.
const LINE = 18;
const SLOP = (TOUCH - LINE) / 2;

/**
 * Where a fork starts: what comes before it is a copy of another agent's
 * conversation, which it opens while that agent is still there.
 */
export const ForkRow = ({ item }: { item: ItemOf<"fork"> }) => {
	useI18n();
	const navigation = useNavigation<NativeStackNavigationProp<Screens>>();
	const title = useView((s) => s.view.tables.agent.get(item.from)?.title ?? null);
	const line = forkLine(title ?? item.title);
	const icon = <Split {...SMALL} />;
	return (
		<View style={styles.fork}>
			{title === null ? (
				<Divider icon={icon}>{line}</Divider>
			) : (
				<Divider
					icon={icon}
					after={
						<Pressable
							accessibilityRole="link"
							hitSlop={SLOP}
							onPress={() => navigation.push("Agent", { agent: item.from })}
							style={({ pressed }) => [
								styles.forkLink,
								pressed ? styles.pressed : null,
							]}
						>
							<Text numberOfLines={2} style={[styles.dividerText, styles.forkTitle]}>
								{line}
							</Text>
						</Pressable>
					}
				/>
			)}
			<Text style={styles.forkNote}>{forkNote(title === null)}</Text>
		</View>
	);
};

/**
 * Where you took the agent back to one of your messages, and how much it
 * left. Until your next message it has Undo, which takes the message out of
 * the box again too. After that it opens what was there as a new agent,
 * when the CLI can copy that. Both need the phone's switch.
 */
export const RewindRow = ({ item }: { item: ItemOf<"rewind"> }) => {
	useI18n();
	const { source, view } = useServices();
	const { agent, readOnly } = useFeed();
	const openMade = useOpenMade();
	const lets = useLetsPhone(useAgentDevice(agent));
	const last = useRewindLine(source, agent, item.id);
	const working = last?.state === "working";
	const undo = async () => {
		if (await undoRewind(source, view.getState().view, agent, item.id))
			quoteInbox.sendRewound(agent, null, false);
	};
	const open = async () =>
		openMade(await openRewound(source, view.getState().view, agent, item.id));
	const finish = () => void finishRewind(source, view.getState().view, agent, item.id);
	const writing = item.files?.state === "writing";
	const acts = !readOnly && !writing && (item.undo || item.open);
	return (
		<View style={styles.fork}>
			<Divider icon={<History {...SMALL} />}>{rewindTitle(item)}</Divider>
			<View style={styles.rewindNote}>
				{writing ? <Spinner size={10} /> : null}
				<Text style={[styles.forkNote, styles.rewindText]}>{rewindNote(item)}</Text>
			</View>
			{acts ? (
				<View style={styles.rewindActs}>
					<View style={styles.rewindButtons}>
						{canFinish(item.files, item.undo) ? (
							<Button
								label={FILES_WORDS.finish}
								tone="link"
								small
								disabled={working || !lets}
								onPress={finish}
							/>
						) : null}
						<Button
							label={item.undo ? REWIND_WORDS.undo : REWIND_WORDS.open}
							tone="link"
							small
							icon={working ? <Spinner size={10} /> : undefined}
							disabled={working || !lets}
							onPress={() => void (item.undo ? undo() : open())}
						/>
					</View>
					{lets ? null : <NeedsSwitch />}
				</View>
			) : null}
			{last?.state === "failed" ? (
				<Text
					accessibilityRole="alert"
					selectable
					style={[styles.forkNote, styles.refusal]}
				>
					{last.reason}
				</Text>
			) : null}
		</View>
	);
};

/** Something the driver can't show yet. */
export const UnknownRow = ({ item }: { item: ItemOf<"unknown"> }) => {
	const { t } = useI18n();
	return (
		<View style={styles.unknown}>
			<Info size={14} strokeWidth={1.9} color={color.mutedForeground} />
			<Text style={styles.noticeText}>{t("MaxHQ can't show this item yet")}</Text>
			<Text numberOfLines={1} selectable style={styles.nativeKind}>
				{item.native_kind}
			</Text>
		</View>
	);
};

const styles = StyleSheet.create({
	error: {
		flexDirection: "row",
		alignItems: "flex-start",
		gap: 10,
		paddingHorizontal: 12,
		paddingVertical: 8,
		borderRadius: radius.lg,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: tint(color.destructive, 0.3),
		backgroundColor: tint(color.destructive, 0.06),
	},
	mark: { marginTop: 3 },
	errorWords: { flex: 1, minWidth: 0, gap: 8 },
	errorText: { color: color.foreground, fontSize: 12.5, lineHeight: 19 },
	retrying: { flexDirection: "row", alignItems: "center", gap: 6, paddingTop: 2 },
	retryingText: { color: color.errorText, fontSize: size.tiny },
	divider: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 2 },
	rule: { flex: 1, minWidth: 12, height: 1, backgroundColor: color.border },
	dividerMiddle: {
		flexShrink: 1,
		flexDirection: "row",
		flexWrap: "wrap",
		alignItems: "center",
		justifyContent: "center",
		columnGap: 6,
	},
	dividerText: {
		flexShrink: 1,
		color: color.mutedForeground,
		fontSize: size.tiny,
		fontVariant: ["tabular-nums"],
		textAlign: "center",
	},
	notice: { flexDirection: "row", alignItems: "flex-start", gap: 8, paddingHorizontal: 6 },
	noticeText: {
		flexShrink: 1,
		minWidth: 0,
		color: color.mutedForeground,
		fontSize: 12.5,
		lineHeight: 19,
	},
	warning: { color: color.busyText },
	handoffEnd: { color: color.secondaryForeground, fontWeight: "500" },
	fork: { gap: 4 },
	forkLink: { flexShrink: 1, minHeight: LINE, justifyContent: "center" },
	forkTitle: { color: color.secondaryForeground, textDecorationLine: "underline" },
	forkNote: {
		paddingHorizontal: 24,
		color: color.mutedForeground,
		fontSize: size.tiny,
		lineHeight: 16,
		textAlign: "center",
	},
	rewindActs: { alignItems: "center", paddingHorizontal: 24 },
	rewindButtons: { flexDirection: "row", justifyContent: "center", gap: 4 },
	rewindNote: {
		flexDirection: "row",
		alignItems: "center",
		justifyContent: "center",
		gap: 6,
		paddingHorizontal: 24,
	},
	rewindText: { flexShrink: 1, paddingHorizontal: 0 },
	refusal: { color: color.errorText },
	pressed: { opacity: 0.6 },
	unknown: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 6 },
	nativeKind: {
		flexShrink: 1,
		minWidth: 0,
		color: color.subtleForeground,
		fontFamily: font.mono,
		fontSize: size.pill,
	},
});
