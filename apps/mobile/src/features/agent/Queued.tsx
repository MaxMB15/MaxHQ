// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The messages waiting for the turn to end, for memory to free up or for the
// agent's worktree, as each says, as dashed bubbles above the compose box, as the desktop shows
// them. Each can go into the turn now, steered in while it works or sent
// now past the prompts that wait, go back to the box to edit, or be taken
// back.
//
// However many wait, they never push the feed or the box off the screen: a
// bubble shows six lines until Show more opens it, and the list scrolls once
// it fills a third of the screen, staying at the newest unless you scrolled
// up.

import { useI18n } from "@maxhq/shared/i18n";

import { type ComponentRef, useEffect, useRef, useState } from "react";
import { ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";

import { queuedText, waitsForWorktree } from "@maxhq/shared/agent-limits/actions";
import { SKIP_WORDS } from "@maxhq/shared/agent-view/dismiss";
import { worktreeWaitText } from "@maxhq/shared/agent-view/worktree-setup";
import type { Agent, SendMode } from "@maxhq/shared/bindings";
import {
	QUEUED_LINES,
	QUEUED_SHARE,
	type QueuedMessage,
	atQueueEnd,
	queuedLook,
} from "@maxhq/shared/composer/send";

import { color, size } from "../../theme";
import { Button } from "../../ui/Button";

/** How a queued message goes into the turn now, or null while nothing runs. */
type Now = Extract<SendMode, "steer" | "interrupt"> | null;

const Bubble = ({
	message,
	now,
	busy,
	waits,
	worktree,
	onSteer,
	onEdit,
	onRemove,
}: {
	message: QueuedMessage;
	now: Now;
	/** What it says it waits for, such as the turn's end. */
	waits: string;
	/** What it says when it waits for the agent's worktree. */
	worktree: string | null;
	busy: boolean;
	onSteer: () => void;
	onEdit: () => void;
	onRemove: () => void;
}) => {
	const { t } = useI18n();
	const [open, setOpen] = useState(false);
	const [lines, setLines] = useState(0);

	const { text, files } = queuedLook(message);
	return (
		<View style={styles.message} accessibilityLabel={t("Queued message")}>
			<View style={styles.bubble}>
				<View>
					<Text style={styles.text} numberOfLines={open ? undefined : QUEUED_LINES}>
						{text}
					</Text>
					{/* Laid out in full behind the text to count its lines. */}
					<Text
						style={[styles.text, styles.measure]}
						accessibilityElementsHidden
						importantForAccessibility="no-hide-descendants"
						onTextLayout={(event) => setLines(event.nativeEvent.lines.length)}
					>
						{text}
					</Text>
				</View>
				{lines > QUEUED_LINES ? (
					<View style={styles.toggle}>
						<Button
							label={open ? t("Show less") : t("Show more")}
							tone="link"
							small
							onPress={() => setOpen((was) => !was)}
						/>
					</View>
				) : null}
				{files > 0 ? (
					<Text style={styles.meta}>{t("{{count}} attachments", { count: files })}</Text>
				) : null}
			</View>
			<Text style={styles.meta}>{worktree ?? waits}</Text>
			<View style={styles.row}>
				{now !== null && worktree === null ? (
					<Button
						label={now === "interrupt" ? SKIP_WORDS.sendNow : t("Steer now")}
						hint={now === "interrupt" ? SKIP_WORDS.sendNowTip : undefined}
						tone="link"
						small
						disabled={busy}
						onPress={onSteer}
					/>
				) : null}
				<Button label={t("Edit")} tone="link" small disabled={busy} onPress={onEdit} />
				<Button label={t("Remove")} tone="link" small disabled={busy} onPress={onRemove} />
			</View>
		</View>
	);
};

/** The waiting messages, oldest first, or nothing when none wait. */
export const QueuedList = ({
	messages,
	now,
	pending,
	agent,
	onSteer,
	onEdit,
	onRemove,
}: {
	messages: readonly QueuedMessage[];
	/** How a message goes into the turn now, or null while nothing runs. */
	now: Now;
	/** The messages an action is under way for. */
	pending: ReadonlySet<string>;
	/** The agent they're for. */
	agent: Pick<Agent, "usage" | "worktree" | "queued_switch" | "takes_messages">;
	onSteer: (message: QueuedMessage) => void;
	onEdit: (message: QueuedMessage) => void;
	onRemove: (message: QueuedMessage) => void;
}) => {
	const { t } = useI18n();
	const { height } = useWindowDimensions();
	const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
	// Whether the list sits at its newest message, and how many it showed.
	const atEnd = useRef(true);
	const shown = useRef(0);
	useEffect(() => {
		if (messages.length === 0) {
			atEnd.current = true;
			shown.current = 0;
		}
	}, [messages.length]);
	return messages.length === 0 ? null : (
		<ScrollView
			ref={scroll}
			accessibilityLabel={t("Queued messages")}
			style={{ maxHeight: height * QUEUED_SHARE }}
			contentContainerStyle={styles.list}
			keyboardShouldPersistTaps="handled"
			nestedScrollEnabled
			scrollEventThrottle={64}
			onScroll={({ nativeEvent: { contentSize, layoutMeasurement, contentOffset } }) => {
				atEnd.current = atQueueEnd(
					contentSize.height,
					layoutMeasurement.height,
					contentOffset.y
				);
			}}
			// A new message keeps the list at the newest; opening one doesn't move it.
			onContentSizeChange={() => {
				if (messages.length > shown.current && atEnd.current) {
					scroll.current?.scrollToEnd({ animated: false });
				}
				shown.current = messages.length;
			}}
		>
			{messages.map((message) => (
				<Bubble
					key={message.id}
					message={message}
					now={now}
					busy={pending.has(message.id)}
					waits={queuedText(message, agent)}
					worktree={waitsForWorktree(message, agent) ? worktreeWaitText(agent) : null}
					onSteer={() => onSteer(message)}
					onEdit={() => onEdit(message)}
					onRemove={() => onRemove(message)}
				/>
			))}
		</ScrollView>
	);
};

const styles = StyleSheet.create({
	list: { gap: 8, paddingHorizontal: 4 },
	message: { alignItems: "flex-end", gap: 2 },
	bubble: {
		maxWidth: "85%",
		borderRadius: 12,
		borderWidth: 1,
		borderStyle: "dashed",
		borderColor: color.input,
		paddingHorizontal: 12,
		paddingVertical: 8,
		gap: 4,
	},
	text: { color: color.secondaryForeground, fontSize: size.small, lineHeight: 18 },
	measure: { position: "absolute", left: 0, right: 0, opacity: 0 },
	toggle: { alignItems: "flex-start" },
	row: { flexDirection: "row", alignItems: "center", gap: 2 },
	meta: { color: color.mutedForeground, fontSize: size.tiny },
});
