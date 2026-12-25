// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The viewer's Conversation tab: the PR's comments by thread, each thread
// where it began. You reply in a thread, resolve it or open it again as
// yourself, and put a comment in the message of an agent linked to the PR.
// A resolved thread folds to its first line.

import { useI18n } from "@maxhq/shared/i18n";

import { ChevronDown, ChevronRight } from "lucide-react";
import { useState } from "react";

import { Markdown } from "@/agent-view/markdown";
import { useView } from "@/app/services";
import { commandReturnHint } from "@/changes/keys";
import { cn } from "@/lib/utils";
import { PRIMARY, SECONDARY, StatusNote } from "@/settings/controls";
import type { Agent, PullComment } from "@maxhq/shared/bindings";
import { useNow } from "@maxhq/shared/lib/clock";
import { useActing } from "@maxhq/shared/pulls/acting";
import { replyKey, useWritten } from "@maxhq/shared/pulls/written";
import { reviewerAt } from "@maxhq/shared/pulls/devices";
import { type CommentThread, threadsOf } from "@maxhq/shared/pulls/threads";
import { commentSnippet } from "@maxhq/shared/pulls/to-agent";
import { formatWhen } from "@maxhq/shared/status/format";
import type { ShownPull } from "@maxhq/shared/ui/store";

import { OutLink } from "./look";
import { AddToMessage, Quiet, SMALL, Status, useReaders, useShownPage } from "./parts";
import { useCommentOnPull, usePull, usePullComments, useResolveThread } from "./queries";
import { Writing } from "./writing";

/** The box a reply is written in. */
const Reply = ({
	textKey,
	busy,
	onSend,
	onClose,
}: {
	/** What its text is kept under until it's sent. */
	textKey: string;
	busy: boolean;
	/** Sends `body`, and resolves with whether it went. */
	onSend: (body: string) => Promise<boolean>;
	onClose: () => void;
}) => {
	const { t } = useI18n();
	const [text, setText] = useWritten(textKey);
	const ready = text.trim() !== "" && !busy;
	const send = async () => {
		if (!ready || !(await onSend(text))) return;
		setText("");
		onClose();
	};
	return (
		<Writing
			text={text}
			onText={setText}
			label={t("Your reply")}
			hint={t("Your reply, in Markdown")}
			rows={3}
			busy={busy}
			onSend={() => void send()}
			onClose={onClose}
		>
			<div className="flex justify-end gap-1.5">
				<button type="button" className={cn(SECONDARY, SMALL)} onClick={onClose}>
					{t("Close")}
				</button>
				<button
					type="button"
					className={cn(PRIMARY, SMALL)}
					title={commandReturnHint()}
					disabled={!ready}
					onClick={() => void send()}
				>
					{busy ? t("Sending") : t("Send")}
				</button>
			</div>
		</Writing>
	);
};

const Comment = ({
	comment,
	shown,
	readers,
	now,
}: {
	comment: PullComment;
	shown: ShownPull;
	readers: readonly Agent[];
	now: number;
}) => (
	<div className="flex flex-col gap-1">
		<div className="flex min-w-0 items-center gap-2 text-[11.5px]">
			<span className="font-[600] text-foreground">{comment.author}</span>
			<span className="shrink-0 text-muted-foreground">{formatWhen(comment.at, now)}</span>
			<span className="ml-auto shrink-0">
				<AddToMessage
					shown={shown}
					readers={readers}
					snippet={() => commentSnippet(shown.key, comment)}
				/>
			</span>
		</div>
		<Markdown text={comment.body} />
	</div>
);

/** One thread, or a comment in none. */
const Thread = ({
	thread,
	shown,
	readers,
	headSha,
	now,
}: {
	thread: CommentThread;
	shown: ShownPull;
	readers: readonly Agent[];
	/** The PR's head while you may reply and resolve, or null. */
	headSha: string | null;
	now: number;
}) => {
	const { t } = useI18n();
	const { id, resolved, comments } = thread;
	const [first] = comments;
	const [open, setOpen] = useState(resolved !== true);
	const [replying, setReplying] = useState(false);
	const reply = useCommentOnPull();
	const resolve = useResolveThread();
	const { note, follow } = useActing();
	const acts = id !== null && headSha !== null;
	const at = { key: shown.key, headSha: headSha ?? "" };
	const Chevron = open ? ChevronDown : ChevronRight;
	const where = first.path
		? first.line === null
			? first.path
			: `${first.path}:${first.line}`
		: null;
	const toggle = async () => {
		const to = resolved !== true;
		const done = resolve.mutateAsync({ pull: at, thread: id ?? "", resolved: to });
		if (await follow(done)) setOpen(!to);
	};
	return (
		<li className="flex flex-col gap-2 rounded-[9px] border border-sidebar-border bg-card px-3 py-2">
			{where !== null || resolved !== null ? (
				<div className="flex min-w-0 items-center gap-2 text-[11.5px] text-muted-foreground">
					<button
						type="button"
						aria-expanded={open}
						onClick={() => setOpen(!open)}
						className="inline-flex min-w-0 items-center gap-1 text-left hover:text-foreground"
					>
						<Chevron aria-hidden size={12} strokeWidth={2.2} className="shrink-0" />
						<span className="min-w-0 truncate font-mono" title={where ?? undefined}>
							{where ?? first.author}
						</span>
					</button>
					{resolved ? (
						<span className="ml-auto shrink-0 text-status-ready-text">
							{t("Resolved")}
						</span>
					) : null}
				</div>
			) : null}
			{open ? (
				<>
					{comments.map((comment) => (
						<Comment
							key={comment.id}
							comment={comment}
							shown={shown}
							readers={readers}
							now={now}
						/>
					))}
					{!acts ? null : replying ? (
						<Reply
							textKey={replyKey(shown.key, id)}
							busy={reply.isPending}
							onSend={(body) =>
								follow(reply.mutateAsync({ pull: at, thread: id, body }))
							}
							onClose={() => setReplying(false)}
						/>
					) : (
						<div className="flex items-center gap-1.5">
							<button
								type="button"
								className={cn(SECONDARY, SMALL)}
								onClick={() => setReplying(true)}
							>
								{t("Reply")}
							</button>
							{resolved === null ? null : (
								<button
									type="button"
									className={cn(SECONDARY, SMALL)}
									disabled={resolve.isPending}
									onClick={() => void toggle()}
								>
									{resolved ? t("Open again") : t("Resolve")}
								</button>
							)}
						</div>
					)}
				</>
			) : null}
			<StatusNote note={note} />
		</li>
	);
};

/** The PR's conversation, by thread, with a link to its forge while you can't reply here. */
export const PullConversationTab = ({ shown }: { shown: ShownPull }) => {
	const { t } = useI18n();
	const comments = usePullComments(shown.device, shown.key);
	const pr = usePull(shown.device, shown.key);
	const readers = useReaders(shown);
	const page = useShownPage(shown);
	const now = useNow(60_000);
	const mayReply = useView((s) => reviewerAt(s.view, now, shown.key) !== null);
	const headSha = mayReply ? (pr.data?.summary.pull.head_sha ?? null) : null;
	const threads = comments.data ? threadsOf(comments.data) : [];
	return (
		<div className="flex flex-col gap-3">
			{mayReply ? null : (
				<OutLink href={page}>
					{shown.key.forge === "gitlab" ? t("Reply on GitLab") : t("Reply on GitHub")}
				</OutLink>
			)}
			{!comments.data ? (
				<Status error={comments.error} what="conversation" />
			) : threads.length === 0 ? (
				<Quiet>{t("No comments yet")}</Quiet>
			) : (
				<ul aria-label={t("Comments")} className="flex flex-col gap-3">
					{threads.map((thread) => (
						<Thread
							key={thread.id ?? thread.comments[0].id}
							thread={thread}
							shown={shown}
							readers={readers}
							headSha={headSha}
							now={now}
						/>
					))}
				</ul>
			)}
		</div>
	);
};
