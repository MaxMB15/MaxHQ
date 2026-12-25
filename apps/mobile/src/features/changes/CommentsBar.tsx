// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The comments on an agent's changes, at the bottom of its Changes screens:
// how many wait, the list they open to, and Add to message, which puts them
// after the draft in the agent's composer and goes there. Nothing sends by
// itself. A comment is written in a small dialog over the diff, which the
// bar of the screen in front draws.

import { formatNumber, useI18n } from "@maxhq/shared/i18n";

import { useIsFocused, useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useRef, useState } from "react";
import {
	KeyboardAvoidingView,
	Modal,
	Pressable,
	ScrollView,
	StyleSheet,
	Text,
	type TextInputInstance,
	View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useStore } from "zustand";

import type { AgentId } from "@maxhq/shared/bindings";
import { type CommentDraft, commentsOf, inOrder } from "@maxhq/shared/changes/comments";
import { quoteInbox } from "@maxhq/shared/pills/quote-inbox";

import type { Screens } from "../../navigation";
import { useView } from "../../services";
import { color, font, radius, size, TOUCH } from "../../theme";
import { Button } from "../../ui/Button";
import { Input } from "../../ui/Field";
import { ChevronDown, ChevronUp } from "../../ui/glyphs";
import { changesComments } from "./kept";

// The quoted lines the dialog shows, which leaves room for the keyboard.
const QUOTED = 4;

/** The box a comment is written in, with the lines it's about over it. */
const CommentDialog = ({ agent, draft }: { agent: AgentId; draft: CommentDraft | null }) => {
	const { t } = useI18n();
	const input = useRef<TextInputInstance>(null);
	const cancel = () => changesComments.cancel(agent);
	return (
		<Modal
			visible={draft !== null}
			transparent
			animationType="fade"
			onShow={() => input.current?.focus()}
			onRequestClose={cancel}
		>
			<KeyboardAvoidingView behavior="padding" style={styles.scrim}>
				{draft ? (
					<View style={styles.card} accessibilityViewIsModal>
						<Text numberOfLines={1} ellipsizeMode="head" style={styles.where}>
							{draft.path}, {draft.lines}
						</Text>
						<Text numberOfLines={QUOTED} style={styles.quote}>
							{draft.quote.slice(0, QUOTED).join("\n")}
						</Text>
						<Input
							ref={input}
							multiline
							value={draft.text}
							onChangeText={(text) => changesComments.type(agent, text)}
							placeholder={t("Comment on {{lines}}", { lines: draft.lines })}
							accessibilityLabel={t("Comment on {{lines}}", { lines: draft.lines })}
							style={styles.input}
						/>
						<View style={styles.buttons}>
							<Button label={t("Cancel")} grow={1} onPress={cancel} />
							<Button
								label={draft.was ? t("Save") : t("Comment")}
								tone="primary"
								grow={1}
								disabled={draft.text.trim() === ""}
								onPress={() => changesComments.keep(agent)}
							/>
						</View>
					</View>
				) : null}
			</KeyboardAvoidingView>
		</Modal>
	);
};

/** The comments waiting, and the button that puts them in the agent's message. */
export const CommentsBar = ({
	agent,
	onShow,
}: {
	agent: AgentId;
	/** Opens a file's diff. */
	onShow: (path: string) => void;
}) => {
	const { t } = useI18n();
	const insets = useSafeAreaInsets();
	const navigation = useNavigation<NativeStackNavigationProp<Screens>>();
	const focused = useIsFocused();
	const list = useStore(changesComments.store, (s) => commentsOf(s, agent));
	const draft = useStore(changesComments.store, (s) => s.drafts[agent] ?? null);
	// A session in a terminal has no composer to put them in.
	const observed = useView((s) => s.view.tables.agent.get(agent)?.control === "observed");
	const [open, setOpen] = useState(false);
	const add = () => {
		const comments = changesComments.take(agent);
		if (comments === null) return;
		navigation.popTo("Agent", { agent });
		// They go as text and not as one pill: the box has no undo, so a stray
		// key on a pill would take every comment along.
		quoteInbox.sendText(agent, comments.text, true);
	};
	const Arrow = open ? ChevronDown : ChevronUp;
	return (
		<>
			{/* Two of these screens can be on the stack, and only the one in front writes. */}
			{focused ? <CommentDialog agent={agent} draft={draft} /> : null}
			{list.length > 0 ? (
				<View
					accessibilityLabel={t("Comments for the agent")}
					style={[styles.bar, { paddingBottom: insets.bottom }]}
				>
					{open ? (
						<ScrollView style={styles.list}>
							{inOrder(list).map((comment) => (
								<View key={comment.id} style={styles.comment}>
									<Pressable
										accessibilityRole="button"
										onPress={() => onShow(comment.path)}
										hitSlop={8}
									>
										<Text
											numberOfLines={1}
											ellipsizeMode="head"
											style={styles.where}
										>
											{comment.path}, {comment.lines}
										</Text>
									</Pressable>
									<Text style={styles.words}>{comment.text}</Text>
									{comment.changed ? (
										<Text style={styles.changed}>
											{t("These lines changed since you wrote this.")}
										</Text>
									) : null}
									<View style={styles.actions}>
										<Button
											small
											label={t("Edit")}
											onPress={() => changesComments.edit(agent, comment.id)}
										/>
										<Button
											small
											tone="danger"
											label={t("Remove")}
											onPress={() =>
												changesComments.remove(agent, comment.id)
											}
										/>
									</View>
								</View>
							))}
						</ScrollView>
					) : null}
					<View style={styles.row}>
						<Pressable
							accessibilityRole="button"
							accessibilityState={{ expanded: open }}
							onPress={() => setOpen(!open)}
							style={styles.count}
						>
							<Arrow size={15} strokeWidth={2.2} color={color.secondaryForeground} />
							<Text style={styles.countText}>
								{t("{{countText}} comments", {
									count: list.length,
									countText: formatNumber(list.length),
								})}
							</Text>
						</Pressable>
						{observed ? (
							<Text style={styles.observed}>
								{t("This agent is in a terminal, so it takes no messages here.")}
							</Text>
						) : (
							<Button
								small
								tone="primary"
								label={t("Add to message")}
								onPress={add}
							/>
						)}
					</View>
				</View>
			) : null}
		</>
	);
};

const styles = StyleSheet.create({
	scrim: {
		flex: 1,
		justifyContent: "center",
		padding: 24,
		backgroundColor: "rgba(0, 0, 0, 0.55)",
	},
	card: {
		gap: 10,
		padding: 16,
		borderRadius: radius.lg,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: color.border,
		backgroundColor: color.card,
	},
	where: { color: color.secondaryForeground, fontFamily: font.mono, fontSize: size.tiny },
	quote: {
		paddingHorizontal: 10,
		paddingVertical: 6,
		borderRadius: radius.sm,
		overflow: "hidden",
		backgroundColor: color.subpanel,
		color: color.terminal,
		fontFamily: font.mono,
		fontSize: size.tiny,
		lineHeight: 17,
	},
	input: { minHeight: 88, maxHeight: 180, textAlignVertical: "top" },
	buttons: { flexDirection: "row", gap: 10 },
	bar: {
		borderTopColor: color.border,
		borderTopWidth: StyleSheet.hairlineWidth,
		backgroundColor: color.background,
	},
	list: {
		maxHeight: 260,
		borderBottomColor: color.border,
		borderBottomWidth: StyleSheet.hairlineWidth,
	},
	comment: {
		gap: 6,
		paddingHorizontal: 14,
		paddingVertical: 10,
		borderBottomColor: color.rowDivider,
		borderBottomWidth: StyleSheet.hairlineWidth,
	},
	words: { color: color.foreground, fontSize: size.small },
	changed: { color: color.busyText, fontSize: size.meta },
	actions: { flexDirection: "row", gap: 8 },
	row: {
		minHeight: 52,
		flexDirection: "row",
		alignItems: "center",
		gap: 10,
		paddingHorizontal: 14,
	},
	count: { minHeight: TOUCH, flexGrow: 1, flexDirection: "row", alignItems: "center", gap: 6 },
	countText: { color: color.foreground, fontSize: size.small, fontWeight: "500" },
	observed: {
		flexShrink: 1,
		color: color.mutedForeground,
		fontSize: size.meta,
		textAlign: "right",
	},
});
