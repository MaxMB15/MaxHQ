// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A PR's Conversation tab, as on the desktop: its comments by thread, each
// thread where it began. You reply in a thread, resolve it or open it again
// as yourself, and put a comment in the message of an agent linked to the
// PR. A resolved thread folds to its first line. While you can't reply from
// here, a link goes to its forge.

import { useI18n } from "@maxhq/shared/i18n";

import { useState } from "react";
import { FlatList, Pressable, StyleSheet, Text, View } from "react-native";

import type { DeviceId, PullComment, PullKey } from "@maxhq/shared/bindings";
import { pullPage } from "@maxhq/shared/forge/forges";
import { useNow } from "@maxhq/shared/lib/clock";
import { commentOnPull, resolveThread } from "@maxhq/shared/pulls/act";
import { readOf } from "@maxhq/shared/pulls/read";
import { type CommentThread, threadsOf } from "@maxhq/shared/pulls/threads";
import { commentSnippet } from "@maxhq/shared/pulls/to-agent";
import { replyKey } from "@maxhq/shared/pulls/written";
import { formatWhen } from "@maxhq/shared/status/format";

import { useServices } from "../../services";
import { color, font, radius, size, TOUCH } from "../../theme";
import { Button } from "../../ui/Button";
import { Chevron } from "../../ui/Icon";
import { MarkdownText } from "../../ui/MarkdownText";
import { usePullToRefresh } from "../../ui/Refresh";
import { usePullAct } from "./act";
import { ActedNote, OutLink } from "./look";
import { pullId, pullWords } from "./pulls";
import { type AddSnippet, Quiet, Status, useAddToMessage } from "./PullTabs";
import { usePullDrops, useRead } from "./read";
import { WriteSheet } from "./WriteSheet";

const Comment = ({
	comment,
	now,
	pull,
	onAdd,
}: {
	comment: PullComment;
	now: number;
	pull: PullKey;
	onAdd: AddSnippet | null;
}) => {
	const { t } = useI18n();
	return (
		<View style={styles.comment}>
			<View style={styles.head}>
				<Text style={styles.author} numberOfLines={1}>
					{comment.author}
				</Text>
				<Text style={styles.when}>{formatWhen(comment.at, now)}</Text>
			</View>
			<MarkdownText text={comment.body} />
			{onAdd ? (
				<View style={styles.buttons}>
					<Button
						small
						label={t("Add to message")}
						onPress={() => onAdd(commentSnippet(pull, comment))}
					/>
				</View>
			) : null}
		</View>
	);
};

/** One thread, or a comment in none. */
const Thread = ({
	thread,
	now,
	pull,
	headSha,
	onAdd,
}: {
	thread: CommentThread;
	now: number;
	pull: PullKey;
	/** The PR's head while you may reply and resolve, or null. */
	headSha: string | null;
	onAdd: AddSnippet | null;
}) => {
	const { t } = useI18n();
	const { id, resolved, comments } = thread;
	const [first] = comments;
	const [open, setOpen] = useState(resolved !== true);
	const [replying, setReplying] = useState(false);
	const { note, busy, act } = usePullAct<"reply" | "resolve">();
	const may = id !== null && headSha !== null ? { id, at: { key: pull, headSha } } : null;
	const where = first.path
		? first.line === null
			? first.path
			: `${first.path}:${first.line}`
		: null;
	const toggle = async () => {
		if (!may) return;
		const to = resolved !== true;
		const done = await act("resolve", (source, view, now) =>
			resolveThread(source, view, now, may.at, may.id, to)
		);
		if (done) setOpen(!to);
	};
	return (
		<View style={styles.thread}>
			{where !== null || resolved !== null ? (
				<Pressable
					accessibilityRole="button"
					accessibilityState={{ expanded: open }}
					onPress={() => setOpen(!open)}
					style={({ pressed }) => [styles.fold, pressed && styles.pressed]}
				>
					<Chevron size={12} dir={open ? "down" : "right"} />
					<Text style={styles.where} numberOfLines={1} ellipsizeMode="head">
						{where ?? first.author}
					</Text>
					{resolved ? <Text style={styles.resolved}>{t("Resolved")}</Text> : null}
				</Pressable>
			) : null}
			{open ? (
				<>
					{comments.map((comment) => (
						<Comment
							key={comment.id}
							comment={comment}
							now={now}
							pull={pull}
							onAdd={onAdd}
						/>
					))}
					{may ? (
						<View style={styles.buttons}>
							<Button
								small
								label={t("Reply")}
								disabled={busy !== null}
								onPress={() => setReplying(true)}
							/>
							{resolved === null ? null : (
								<Button
									small
									label={resolved ? t("Open again") : t("Resolve")}
									disabled={busy !== null}
									onPress={() => void toggle()}
								/>
							)}
						</View>
					) : null}
				</>
			) : null}
			{replying ? null : <ActedNote note={note} />}
			{may ? (
				<WriteSheet
					open={replying}
					title={t("Your reply")}
					hint={t("Your reply, in Markdown")}
					textKey={replyKey(pull, may.id)}
					busy={busy === "reply"}
					note={note}
					onClose={() => setReplying(false)}
					onSend={(body) =>
						act("reply", (source, view, now) =>
							commentOnPull(source, view, now, may.at, may.id, body)
						)
					}
				/>
			) : null}
		</View>
	);
};

/** The PR's conversation, by thread. `headSha` is its head while you may reply. */
export const PullConversationTab = ({
	device,
	pull,
	page,
	headSha,
}: {
	device: DeviceId;
	pull: PullKey;
	page?: string | null;
	headSha: string | null;
}) => {
	const { t } = useI18n();

	const { source } = useServices();
	const now = useNow(60_000);
	const comments = useRead(
		`${device}\n${pullId(pull)}`,
		async () =>
			threadsOf(
				readOf(
					await source.pullComments(device, pull.repo, pull.number, pull.host),
					"pull_comments"
				).comments
			),
		usePullDrops()
	);
	const refresh = usePullToRefresh(comments.reload);
	const add = useAddToMessage(pull);
	return (
		<FlatList
			data={comments.data ?? []}
			keyExtractor={(thread) => thread.id ?? String(thread.comments[0].id)}
			contentContainerStyle={styles.content}
			refreshControl={refresh}
			ListHeaderComponent={
				headSha === null ? (
					<OutLink url={pullPage(pull, { url: page })}>
						{pullWords(pull.forge).reply()}
					</OutLink>
				) : undefined
			}
			renderItem={({ item }) => (
				<Thread thread={item} now={now} pull={pull} headSha={headSha} onAdd={add} />
			)}
			ListEmptyComponent={
				comments.data ? (
					<Quiet>{t("No comments yet")}</Quiet>
				) : (
					<Status error={comments.error} what="conversation" />
				)
			}
		/>
	);
};

const styles = StyleSheet.create({
	content: { gap: 14, padding: 14, paddingBottom: 40 },
	thread: {
		gap: 10,
		paddingHorizontal: 12,
		paddingVertical: 10,
		borderRadius: radius.lg,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: color.border,
		backgroundColor: color.card,
	},
	fold: { minHeight: TOUCH - 12, flexDirection: "row", alignItems: "center", gap: 6 },
	pressed: { opacity: 0.6 },
	where: {
		flex: 1,
		color: color.mutedForeground,
		fontFamily: font.mono,
		fontSize: size.tiny,
	},
	resolved: { color: color.readyText, fontSize: size.tiny },
	comment: { gap: 6 },
	head: { flexDirection: "row", alignItems: "baseline", gap: 8 },
	author: { flexShrink: 1, color: color.foreground, fontSize: size.tiny, fontWeight: "600" },
	when: { color: color.mutedForeground, fontSize: size.tiny },
	buttons: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
});
