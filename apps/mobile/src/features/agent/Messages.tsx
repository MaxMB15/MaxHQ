// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What you sent, on the right in a bubble, the files the agent sent you, on
// the left in a frame, and the agent's reply as Markdown across the column,
// with a button under it that copies the reply and, on the last one of a
// turn, More, which forks the agent from there. More under a message of
// yours that started a turn takes the agent back to it. A picture in either
// opens whole on a tap, and a video plays on one. A file you placed in your message's text carries
// the number its pill shows. A pill in what you sent opens its agent, note,
// pull request, visual or picture on a tap, and words you select in a reply
// go in the box below as a quote.

import { t, useI18n, formatNumber } from "@maxhq/shared/i18n";

import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import * as Clipboard from "expo-clipboard";
import { useCallback, useEffect, useMemo } from "react";
import {
	Animated,
	Linking,
	Pressable,
	StyleSheet,
	Text,
	useAnimatedValue,
	View,
} from "react-native";

import {
	FORK_WORDS,
	forkableTurns,
	forkAfter,
	useForkState,
	useForkTurn,
} from "@maxhq/shared/agent-view/fork";
import {
	attachmentMeta,
	formatBytes,
	saidBy,
	sentFilesLine,
} from "@maxhq/shared/agent-view/format";
import { canRewind } from "@maxhq/shared/agent-view/rewind";
import { isVideo } from "@maxhq/shared/agent-view/viewer-files";
import type {
	AttachmentId,
	AttachmentRef,
	TimelineItem,
	Timestamp,
	TurnId,
} from "@maxhq/shared/bindings";
import { copyLabel, useCopyWith } from "@maxhq/shared/lib/copy";
import { quoteInbox } from "@maxhq/shared/pills/quote-inbox";
import { makeQuote } from "@maxhq/shared/pills/quote";
import { sentMessage } from "@maxhq/shared/pills/sent";
import { agentKindName, kindName } from "@maxhq/shared/status/agent-kind";
import { formatClock } from "@maxhq/shared/status/format";
import { startedTurn } from "@maxhq/shared/timeline/rewind-turn";
import { VisualOriginContext } from "@maxhq/shared/visuals/origin";

import type { Screens } from "../../navigation";
import { useServices, useSteadyView, useView } from "../../services";
import { color, radius, size, tint } from "../../theme";
import {
	Check,
	CircleAlert,
	Copy,
	File,
	FileText,
	Film,
	Folder,
	ImageIcon,
	Play,
} from "../../ui/glyphs";
import { opensInBrowser, withCaret } from "../../ui/markdown";
import { showSheet } from "../../ui/choose";
import { ActivityDot, Spinner } from "../../ui/Dot";
import { More } from "../../ui/Icon";
import { MarkdownText } from "../../ui/MarkdownText";
import { useReduceMotion } from "../../ui/motion";
import { PictureThumbs, showPicture } from "../../ui/Picture";
import { quoteOfSelection } from "../composer/quote";
import { sentMarkdown } from "../composer/sent-markdown";
import { useAgentDevice } from "../changes/use-changes";
import { useLetsPhone } from "../phone/everything";
import { useFeedOrigin } from "../visuals/feed-origin";
import { openVisual, visualOfItem } from "../visuals/visual";
import { useFeed } from "./feed-context";
import { useOpenMade } from "./open-made";
import { messageSheet, replySheet } from "./reply-sheet";
import { blockedNow } from "./rewind";

type ItemOf<K extends TimelineItem["kind"]> = Extract<TimelineItem, { kind: K }>;

/**
 * Who wrote a message and when, for a screen reader to hear and to go from
 * message to message by. Nothing shows.
 */
const SaidBy = ({ by, at }: { by: "you" | "agent"; at: Timestamp | null }) => {
	useI18n();
	const { agent, vendor } = useFeed();
	const name = useView(({ view: { tables } }) => {
		const found = tables.agent.get(agent);
		return found ? agentKindName(found, tables.account, tables.model_server) : kindName(vendor);
	});
	return (
		<View
			accessible
			accessibilityRole="header"
			accessibilityLabel={saidBy(by === "you" ? null : name, at)}
			style={styles.saidBy}
		/>
	);
};

const FILE_ICON = { pdf: FileText, file: File, folder: Folder, image: ImageIcon } as const;

// What a file is, with its size, and first the number its pill shows, such as "PDF 1, 412 KB".
const metaOf = (file: AttachmentRef, number: number | undefined): string =>
	number === undefined
		? attachmentMeta(file)
		: t("{{type}} {{number}}, {{size}}", {
				type: file.kind === "pdf" ? "PDF" : t("Image"),
				number: formatNumber(number),
				size: formatBytes(file.bytes),
			});

/** Opens a file on the File screen, which gives the size, with Save or Share, of one the phone can't draw. */
const useOpenFile = (file: AttachmentRef) => {
	const { agent } = useFeed();
	const navigation = useNavigation<NativeStackNavigationProp<Screens>>();
	return () => navigation.navigate("File", { agent, path: file.path });
};

// A video as a frame to tap, which plays it. Nothing of it comes from the
// device before that, since even its size makes the device read the whole
// file.
const VideoCard = ({ file }: { file: AttachmentRef }) => {
	const { t } = useI18n();
	const open = useOpenFile(file);
	return (
		<Pressable
			accessibilityRole="button"
			accessibilityLabel={t("Play {{label}}", { label: file.name })}
			onPress={open}
			style={({ pressed }) => [styles.video, pressed && styles.pressed]}
		>
			<View style={styles.play}>
				<Play size={18} strokeWidth={2.2} color={color.terminal} />
			</View>
			<View style={styles.videoStrip}>
				<Film size={12} strokeWidth={1.9} color={color.terminal} />
				<Text numberOfLines={1} ellipsizeMode="middle" style={styles.videoName}>
					{file.name}
				</Text>
				<Text style={styles.videoMeta}>{formatBytes(file.bytes)}</Text>
			</View>
		</Pressable>
	);
};

const FileChip = ({ file, number }: { file: AttachmentRef; number: number | undefined }) => {
	const { t } = useI18n();
	const Icon = FILE_ICON[file.kind];
	const open = useOpenFile(file);
	return (
		<Pressable
			accessibilityRole="button"
			accessibilityHint={t("Show {{name}}", { name: file.name })}
			disabled={file.kind === "folder"}
			onPress={open}
			style={({ pressed }) => [styles.chip, pressed && styles.pressed]}
		>
			<View style={styles.chipIcon}>
				<Icon size={14} strokeWidth={1.8} color={color.secondaryForeground} />
			</View>
			<View style={styles.chipText}>
				<Text numberOfLines={1} style={styles.chipName}>
					{file.name}
				</Text>
				<Text numberOfLines={1} style={styles.chipMeta}>
					{metaOf(file, number)}
				</Text>
			</View>
		</Pressable>
	);
};

// The pictures in a row above the videos, and the other files under them.
const Attachments = ({
	files,
	numbers,
}: {
	files: readonly AttachmentRef[];
	/** The number each placed image and PDF shows on its pill. */
	numbers?: ReadonlyMap<AttachmentId, number>;
}) => {
	const { agent } = useFeed();
	const videos = files.filter(isVideo);
	const others = files.filter((file) => file.kind !== "image" && !isVideo(file));
	return (
		<>
			<PictureThumbs
				agent={agent}
				files={files.filter((file) => file.kind === "image")}
				numbers={numbers}
			/>
			{videos.map((file) => (
				<VideoCard key={file.id} file={file} />
			))}
			{others.length > 0 ? (
				<View style={styles.chips}>
					{others.map((file) => (
						<FileChip key={file.id} file={file} number={numbers?.get(file.id)} />
					))}
				</View>
			) : null}
		</>
	);
};

/** The dots under a message or a reply, which open its own sheet. */
const MoreDots = ({ onPress }: { onPress: () => void }) => {
	const { t } = useI18n();
	return (
		<Pressable
			accessibilityRole="button"
			accessibilityLabel={t("More")}
			hitSlop={11}
			onPress={onPress}
			style={styles.action}
		>
			<More size={16} />
		</Pressable>
	);
};

// Your message's own sheet, which takes the agent back to just before it.
const MessageMore = ({ turn, onRewind }: { turn: TurnId; onRewind: (turn: TurnId) => void }) => {
	const { view } = useServices();
	const { agent } = useFeed();
	const lets = useLetsPhone(useAgentDevice(agent));
	const more = () => {
		const blocked = blockedNow(view.getState().view, agent);
		showSheet(messageSheet(blocked, lets, () => onRewind(turn)));
	};
	return <MoreDots onPress={more} />;
};

/**
 * A message you sent. One that started a turn has More, unless nothing in
 * this feed takes the agent back.
 */
export const UserMessage = ({ item }: { item: ItemOf<"user_message"> }) => {
	const { t } = useI18n();
	const { agent, onRewind } = useFeed();
	const goes = useView((s) => onRewind !== null && canRewind(s.view, agent));
	const turn = goes ? startedTurn(item) : null;
	const navigation = useNavigation<NativeStackNavigationProp<Screens>>();
	const agents = useSteadyView().tables.agent;

	const at = item.started_at ?? item.completed_at;
	const sent = useMemo(() => sentMessage(item), [item]);
	const text = useMemo(
		() => sentMarkdown(sent.pieces, sent.factsOf, sent.numbers, (id) => agents.get(id)?.title),
		[sent, agents]
	);
	// A tap on a pill's chip opens what it names, where the phone can.
	const onPill = useCallback(
		(index: number) => {
			const piece = sent.pieces[index];
			if (!piece || piece.type === "text") return;
			if (piece.type === "git") {
				if (opensInBrowser(piece.ref.url)) Linking.openURL(piece.ref.url).catch(() => {});
				return;
			}
			const { ref } = piece;
			if (ref.type === "agent") navigation.push("Agent", { agent: ref.agent });
			else if (ref.type === "note")
				navigation.push("Note", { project: ref.project, note: ref.note });
			else if (ref.type === "visual") {
				const file = sent.files.get(ref.attachment);
				if (file) openVisual(visualOfItem(agent, { title: ref.title, attachment: file }));
			} else if (ref.type === "attachment") {
				const file = sent.files.get(ref.id);
				if (file?.kind === "image") showPicture(agent, file);
			}
		},
		[agent, navigation, sent]
	);
	return (
		<View style={styles.mine}>
			<SaidBy by="you" at={at} />
			<View style={[styles.bubble, styles.bubbleMine]}>
				<Attachments files={sent.shown} numbers={sent.numbers} />
				{text ? <MarkdownText text={text} mine onPill={onPill} /> : null}
			</View>
			<View style={styles.mineFoot}>
				{turn !== null && onRewind ? <MessageMore turn={turn} onRewind={onRewind} /> : null}
				{at !== null ? (
					<Text style={styles.time}>
						{item.delivery === "steer"
							? t("{{time}}, sent while it worked", { time: formatClock(at) })
							: formatClock(at)}
					</Text>
				) : null}
			</View>
		</View>
	);
};

/** Files the agent sent you, with the message it sent with them. */
export const AgentAttachments = ({ item }: { item: ItemOf<"agent_attachments"> }) => {
	const at = item.completed_at ?? item.started_at;
	const sent = sentFilesLine(item.attachments.length);
	return (
		<View style={styles.theirs}>
			<SaidBy by="agent" at={at} />
			<View style={[styles.bubble, styles.bubbleTheirs]}>
				<Attachments files={item.attachments} />
				{item.text ? <MarkdownText text={item.text} /> : null}
			</View>
			<Text style={[styles.time, styles.timeTheirs]}>
				{at !== null ? `${sent}, ${formatClock(at)}` : sent}
			</Text>
		</View>
	);
};

/** An update the agent posted while it keeps working, with any files it sent. */
export const AgentUpdate = ({ item }: { item: ItemOf<"agent_update"> }) => {
	const { t } = useI18n();
	const at = item.completed_at ?? item.started_at;
	const files = item.attachments ?? [];
	return (
		<View style={styles.update} testID="agent-update">
			<SaidBy by="agent" at={at} />
			<View style={styles.updateTop}>
				<ActivityDot look="update" decorative surface={color.card} />
				<Text style={styles.updateLabel}>{t("Update", { context: "post" })}</Text>
				{at !== null ? <Text style={styles.time}>{formatClock(at)}</Text> : null}
			</View>
			{item.message ? <MarkdownText text={item.message} /> : null}
			{files.length > 0 ? <Attachments files={files} /> : null}
		</View>
	);
};

// "Writing", fading in and out, until the first words arrive.
const Writing = () => {
	const { t } = useI18n();

	const opacity = useAnimatedValue(1);
	const still = useReduceMotion();
	useEffect(() => {
		if (still) {
			opacity.setValue(1);
			return;
		}
		const pulse = Animated.loop(
			Animated.sequence([
				Animated.timing(opacity, { toValue: 0.5, duration: 1000, useNativeDriver: true }),
				Animated.timing(opacity, { toValue: 1, duration: 1000, useNativeDriver: true }),
			])
		);
		pulse.start();
		return () => pulse.stop();
	}, [opacity, still]);
	return <Animated.Text style={[styles.writing, { opacity }]}>{t("Writing")}</Animated.Text>;
};

const COPY_ICON = { idle: Copy, copied: Check, failed: CircleAlert } as const;

const CopyReply = ({ text }: { text: string }) => {
	const { t } = useI18n();

	const [state, copy] = useCopyWith(Clipboard.setStringAsync);
	const Icon = COPY_ICON[state];
	return (
		<Pressable
			accessibilityRole="button"
			accessibilityLabel={state === "idle" ? t("Copy the reply as Markdown") : undefined}
			hitSlop={8}
			onPress={() => copy(text)}
			style={styles.action}
		>
			<Icon size={12} strokeWidth={1.9} color={color.mutedForeground} />
			<Text style={styles.actionText}>{copyLabel(state, t("Copy"))}</Text>
		</Pressable>
	);
};

// The reply's own sheet, which forks the agent after the turn. Copying a
// long conversation takes up to a minute, and Forking shows here meanwhile.
const ReplyMore = ({ turn }: { turn: TurnId }) => {
	const openMade = useOpenMade();
	const { source, view } = useServices();
	const { agent } = useFeed();
	const lets = useLetsPhone(useAgentDevice(agent));
	if (useForkState(source, agent, turn)?.state === "working")
		return (
			<View accessible accessibilityRole="progressbar" style={styles.action}>
				<Spinner size={10} />
				<Text style={styles.actionText}>{FORK_WORDS.working}</Text>
			</View>
		);
	const fork = () => void forkAfter(source, view.getState().view, agent, turn).then(openMade);
	return <MoreDots onPress={() => showSheet(replySheet(lets, fork))} />;
};

const ForkRefusal = ({ turn }: { turn: TurnId }) => {
	const { source } = useServices();
	const { agent } = useFeed();
	const fork = useForkState(source, agent, turn);
	return fork?.state === "failed" ? (
		<Text accessibilityRole="alert" selectable style={styles.refusal}>
			{fork.reason}
		</Text>
	) : null;
};

/**
 * The agent's reply, and once it has finished, a button that copies its
 * Markdown. The last reply of a turn that ended has More too. While the
 * agent's box shows, words you select in it can go there as a quote, and so
 * can a visual's errors.
 */
export const AssistantMessage = ({ item }: { item: ItemOf<"assistant_message"> }) => {
	const { agent, store } = useFeed();
	const forkable = useView((s) => forkableTurns(s.view, agent));
	const turn = useForkTurn(store, item.id, forkable);
	const origin = useFeedOrigin(item);
	const onQuote = useCallback(
		(selected: string) => {
			const anchor = quoteOfSelection(item.text, selected);
			if (origin && anchor) {
				quoteInbox.send(agent, makeQuote(origin.agent, item, anchor), true);
			}
		},
		[agent, item, origin]
	);
	if (item.text === "" && item.streaming) return <Writing />;
	return (
		<View style={styles.reply}>
			<SaidBy by="agent" at={item.completed_at ?? item.started_at} />
			<VisualOriginContext value={origin}>
				<MarkdownText
					text={item.streaming ? withCaret(item.text) : item.text}
					streaming={item.streaming}
					agent={agent}
					onQuote={origin ? onQuote : undefined}
				/>
			</VisualOriginContext>
			{!item.streaming && item.text.trim() !== "" ? (
				<View style={styles.actions}>
					<CopyReply text={item.text} />
					{turn !== null ? <ReplyMore turn={turn} /> : null}
				</View>
			) : null}
			{turn !== null ? <ForkRefusal turn={turn} /> : null}
		</View>
	);
};

const styles = StyleSheet.create({
	pressed: { backgroundColor: color.accent },
	// VoiceOver skips what has no size.
	saidBy: { position: "absolute", top: 0, left: 0, width: 1, height: 1 },
	mine: { alignItems: "flex-end", gap: 4 },
	theirs: { alignItems: "flex-start", gap: 4 },
	bubble: {
		maxWidth: "78%",
		minWidth: 0,
		gap: 9,
		paddingHorizontal: 12,
		paddingVertical: 10,
		borderRadius: 12,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: color.track,
	},
	bubbleMine: { backgroundColor: color.secondary },
	bubbleTheirs: { backgroundColor: color.card },
	time: { color: color.mutedForeground, fontSize: size.pill, fontVariant: ["tabular-nums"] },
	mineFoot: { flexDirection: "row", alignItems: "center", gap: 10, paddingRight: 4 },
	timeTheirs: { paddingLeft: 4 },
	video: {
		width: 224,
		maxWidth: "100%",
		aspectRatio: 16 / 9,
		alignItems: "center",
		justifyContent: "center",
		overflow: "hidden",
		borderRadius: radius.md,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: color.input,
		backgroundColor: color.canvas,
	},
	play: {
		width: 44,
		height: 44,
		alignItems: "center",
		justifyContent: "center",
		// The triangle's weight sits left of its box's middle.
		paddingLeft: 3,
		marginBottom: 16,
		borderRadius: 22,
		backgroundColor: tint("#000000", 0.55),
	},
	videoStrip: {
		position: "absolute",
		left: 0,
		right: 0,
		bottom: 0,
		flexDirection: "row",
		alignItems: "center",
		gap: 6,
		paddingHorizontal: 8,
		paddingVertical: 4,
		backgroundColor: tint("#000000", 0.6),
	},
	videoName: { flexShrink: 1, flexGrow: 1, color: color.terminal, fontSize: size.tiny },
	videoMeta: { color: color.terminal, fontSize: size.tiny, fontVariant: ["tabular-nums"] },
	chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
	update: {
		alignSelf: "flex-start",
		maxWidth: "78%",
		minWidth: 0,
		gap: 6,
		paddingHorizontal: 12,
		paddingVertical: 10,
		borderRadius: radius.md,
		borderWidth: 1,
		borderColor: color.border,
		borderLeftWidth: 3,
		borderLeftColor: color.primary,
		backgroundColor: color.card,
	},
	updateTop: { flexDirection: "row", alignItems: "center", gap: 8 },
	updateLabel: { color: color.foregroundStrong, fontSize: size.pill, fontWeight: "600" },
	chip: {
		height: 40,
		maxWidth: 260,
		minWidth: 0,
		flexDirection: "row",
		alignItems: "center",
		gap: 8,
		paddingLeft: 8,
		paddingRight: 12,
		borderRadius: radius.md,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: color.input,
		backgroundColor: color.card,
	},
	chipIcon: {
		width: 26,
		height: 26,
		alignItems: "center",
		justifyContent: "center",
		borderRadius: 5,
		backgroundColor: color.border,
	},
	chipText: { flexShrink: 1, minWidth: 0 },
	chipName: { color: color.foreground, fontSize: size.meta },
	chipMeta: { color: color.mutedForeground, fontSize: size.pill },
	writing: { color: color.mutedForeground, fontSize: size.small },
	reply: { gap: 4 },
	actions: { flexDirection: "row", alignItems: "center", gap: 16 },
	action: {
		height: 22,
		flexDirection: "row",
		alignItems: "center",
		gap: 6,
	},
	refusal: { color: color.errorText, fontSize: size.meta },
	actionText: { color: color.mutedForeground, fontSize: size.tiny },
});
