// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The comments on an agent's changes: the box you write one in, under its
// lines, the note it becomes, and the bar at the bottom of the pane that
// gathers them until you put them in the agent's message.

import { ChevronDown, ChevronRight } from "lucide-react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { useStore } from "zustand";

import { openAgent } from "@/app/open-agent";
import { useServices, useView } from "@/app/services";
import { focusNowhere } from "@/lib/focus";
import { cn } from "@/lib/utils";
import { PlainBox } from "@/speech/plain-box";
import { PRIMARY, SECONDARY } from "@/settings/controls";
import type { AgentId } from "@maxhq/shared/bindings";
import {
	type ChangesComments,
	commentsOf,
	type CommentDraft,
	inOrder,
	type LineComment,
} from "@maxhq/shared/changes/comments";
import { t, formatNumber, useI18n } from "@maxhq/shared/i18n";
import { quoteInbox } from "@maxhq/shared/pills/quote-inbox";

import { commandReturnHint } from "./keys";
import { commentsIn } from "./state";

const LINK =
	"cursor-pointer rounded-[4px] text-[11.5px] text-muted-foreground hover:text-foreground hover:underline";
/** The small size of a button in the pane. */
export const SMALL = "h-[26px] px-2.5 text-[12px]";
const CARD = "my-1.5 mr-3 ml-2 max-w-[640px] rounded-[9px] border bg-card px-3 py-2 font-sans";

/** The box a comment is written in. ⌘↩ keeps it and Esc drops it. */
export const CommentBox = ({
	agent,
	draft,
	comments,
}: {
	agent: AgentId;
	draft: CommentDraft;
	comments: ChangesComments;
}) => {
	const { t } = useI18n();
	const field = useRef<HTMLTextAreaElement>(null);
	const fresh = useRef(draft.text === (draft.was?.text ?? ""));
	// The diff makes the box's place in its own frame, and a field with no
	// place yet takes no focus.
	useEffect(() => {
		const frame = requestAnimationFrame(() => {
			// One you wrote before a restart comes back while you may be typing elsewhere.
			if (!fresh.current && !focusNowhere()) return;
			const input = field.current;
			input?.focus({ preventScroll: true });
			input?.setSelectionRange(input.value.length, input.value.length);
		});
		return () => cancelAnimationFrame(frame);
	}, []);
	const onKeyDown = (event: KeyboardEvent) => {
		if (event.nativeEvent.isComposing) return;
		const done =
			event.key === "Escape"
				? comments.cancel
				: event.key === "Enter" && (event.metaKey || event.ctrlKey)
					? comments.keep
					: null;
		if (!done) return;
		event.preventDefault();
		event.stopPropagation();
		done(agent);
	};
	return (
		<div className={cn(CARD, "border-input")} onKeyDown={onKeyDown}>
			<PlainBox>
				<textarea
					ref={field}
					rows={3}
					value={draft.text}
					onChange={(event) => comments.type(agent, event.target.value)}
					aria-label={t("Comment on {{lines}}", { lines: draft.lines })}
					placeholder={t("Comment on {{lines}}", { lines: draft.lines })}
					className="block w-full resize-y bg-transparent text-[12.5px] leading-[18px] text-foreground outline-none placeholder:text-subtle-foreground"
				/>
			</PlainBox>
			<div className="mt-1.5 flex justify-end gap-1.5">
				<button
					type="button"
					className={cn(SECONDARY, SMALL)}
					onClick={() => comments.cancel(agent)}
				>
					{t("Cancel")}
				</button>
				<button
					type="button"
					className={cn(PRIMARY, SMALL)}
					title={commandReturnHint()}
					disabled={draft.text.trim() === ""}
					onClick={() => comments.keep(agent)}
				>
					{draft.was ? t("Save") : t("Comment")}
				</button>
			</div>
		</div>
	);
};

const NoteActions = ({
	agent,
	comment,
	comments,
	onEdit,
}: {
	agent: AgentId;
	comment: LineComment;
	comments: ChangesComments;
	/** Opens it for a change, where its lines still show. */
	onEdit?: () => void;
}) => {
	const { t } = useI18n();
	return (
		<span className="flex shrink-0 gap-2.5">
			{onEdit ? (
				<button type="button" className={LINK} onClick={onEdit}>
					{t("Edit")}
				</button>
			) : null}
			<button
				type="button"
				className={LINK}
				onClick={() => comments.remove(agent, comment.id)}
			>
				{t("Remove")}
			</button>
		</span>
	);
};

/** A comment under its lines. */
export const CommentNote = ({
	agent,
	comment,
	comments,
}: {
	agent: AgentId;
	comment: LineComment;
	comments: ChangesComments;
}) => {
	useI18n();
	return (
		<div className={cn(CARD, "flex items-start gap-3 border-border")}>
			<p className="min-w-0 flex-1 text-[12.5px] leading-[18px] break-words whitespace-pre-wrap text-foreground">
				{comment.text}
			</p>
			<NoteActions
				agent={agent}
				comment={comment}
				comments={comments}
				onEdit={() => comments.edit(agent, comment.id)}
			/>
		</div>
	);
};

/** The comments waiting, and the button that puts them in the agent's message. */
export const CommentsBar = ({
	agent,
	stray,
	onShow,
}: {
	agent: AgentId;
	/** The comment being written, when the list doesn't show its lines anymore. */
	stray: CommentDraft | null;
	/** Goes to a file in the list. */
	onShow: (path: string) => void;
}) => {
	useI18n();
	const services = useServices();
	const comments = commentsIn(services);
	const list = useStore(comments.store, (state) => commentsOf(state, agent));
	// A session in a terminal has no composer to put them in.
	const observed = useView((s) => s.view.tables.agent.get(agent)?.control === "observed");
	const [open, setOpen] = useState(false);
	if (list.length === 0 && !stray) return null;
	const add = () => {
		const snippet = comments.take(agent);
		if (snippet === null) return;
		quoteInbox.send(agent, snippet, true);
		openAgent(services, agent);
	};
	const Chevron = open ? ChevronDown : ChevronRight;
	return (
		<section
			aria-label={t("Comments for the agent")}
			className="shrink-0 border-t border-border bg-background"
		>
			{stray ? (
				<div className="border-b border-border px-1 pt-1.5">
					<p className="truncate px-2 font-mono text-[11.5px] text-secondary-foreground">
						{stray.path}, {stray.lines}
					</p>
					<CommentBox agent={agent} draft={stray} comments={comments} />
				</div>
			) : null}
			{list.length > 0 ? (
				<>
					{open ? (
						<ul className="max-h-[200px] overflow-y-auto border-b border-border py-1">
							{inOrder(list).map((comment) => (
								<li
									key={comment.id}
									className="flex items-start gap-3 px-3 py-1.5 text-[12px]"
								>
									<div className="min-w-0 flex-1">
										<button
											type="button"
											onClick={() => onShow(comment.path)}
											className="block max-w-full truncate text-left font-mono text-[11.5px] text-secondary-foreground hover:text-foreground hover:underline"
											title={comment.path}
										>
											{comment.path}, {comment.lines}
										</button>
										<p className="break-words whitespace-pre-wrap text-foreground">
											{comment.text}
										</p>
										{comment.changed ? (
											<p className="text-[11.5px] text-status-busy-text">
												{t("These lines changed since you wrote this.")}
											</p>
										) : null}
									</div>
									<NoteActions
										agent={agent}
										comment={comment}
										comments={comments}
									/>
								</li>
							))}
						</ul>
					) : null}
					<div className="flex min-h-10 flex-wrap items-center gap-2 px-3 py-1.5">
						<button
							type="button"
							aria-expanded={open}
							onClick={() => setOpen(!open)}
							className="inline-flex items-center gap-1 text-[12.5px] font-[550] text-foreground"
						>
							<Chevron aria-hidden size={13} strokeWidth={2.2} />
							{t("{{countText}} comments", {
								count: list.length,
								countText: formatNumber(list.length),
							})}
						</button>
						{observed ? (
							<span className="min-w-0 flex-1 text-right text-[11.5px] text-muted-foreground">
								{t("This agent is in a terminal, so it takes no messages here.")}
							</span>
						) : (
							<button
								type="button"
								className={cn(PRIMARY, SMALL, "ml-auto")}
								onClick={add}
							>
								{t("Add to message")}
							</button>
						)}
					</div>
				</>
			) : null}
		</section>
	);
};
