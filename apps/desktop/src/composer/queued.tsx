// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The messages waiting for the turn to end, as dashed bubbles above the
// composer. Each can still go into the turn now, or past the prompts that
// wait on you, come back for editing, or be taken back. One that waits for
// memory says its place in line, and the first of them can start now. One
// that waits for the agent's worktree says so, and the line above says what
// it's waiting on. One that waits for a switch says that, under the switch's
// pill.
//
// However many wait, they never push the conversation or the box out of the
// pane: a bubble shows six lines until Show more opens it, and the list
// scrolls once it fills a third of the pane, staying at the newest unless
// you scrolled up. A low pane shows how many wait, and a click opens them.

import { Clock, MemoryStick, Paperclip } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";

import { plural } from "@maxhq/shared/status/format";

import { LowFold } from "@/components/ui/low-fold";
import { Tooltip } from "@/components/ui/tooltip";
import { COLUMN, COLUMN_ROOM } from "@/lib/column";
import { cn } from "@/lib/utils";
import { queuedText, waitsForMemory, waitsForWorktree } from "@maxhq/shared/agent-limits/actions";
import { waitingText } from "@maxhq/shared/agent-limits/usage";
import { SKIP_WORDS } from "@maxhq/shared/agent-view/dismiss";
import { worktreeWaitText } from "@maxhq/shared/agent-view/worktree-setup";
import type { Agent } from "@maxhq/shared/bindings";
import {
	QUEUED_SHARE,
	type QueuedMessage,
	atQueueEnd,
	nowMode,
	queuedLook,
} from "@maxhq/shared/composer/send";
import { t as translate, useI18n } from "@maxhq/shared/i18n";

/** How a waiting message can go at once, if it can. */
type Now = ReturnType<typeof nowMode>;

const ACTION =
	"h-[22px] shrink-0 rounded-[5px] px-[7px] text-[11.5px] text-secondary-foreground outline-none hover:bg-border hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";

const NOW_BUTTON =
	"h-[22px] shrink-0 rounded-[5px] border border-input bg-secondary px-2 text-[11.5px] text-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";

/** What a message waiting for memory says, and whether it can start now. */
type MemoryLine = { readonly text: string; readonly start: boolean };

/** A waiting message's text: six lines (QUEUED_LINES) until you open it. */
const QueuedText = ({ text }: { text: string }) => {
	useI18n();
	const ref = useRef<HTMLParagraphElement>(null);
	const [open, setOpen] = useState(false);
	const [long, setLong] = useState(false);
	// Measured while shut, so Show more shows only when lines are hidden.
	useLayoutEffect(() => {
		const box = ref.current;
		if (box === null || open) return;
		const measure = () => setLong(box.scrollHeight > box.clientHeight + 1);
		measure();
		if (typeof ResizeObserver === "undefined") return;
		const watch = new ResizeObserver(measure);
		watch.observe(box);
		return () => watch.disconnect();
	}, [text, open]);
	return (
		<>
			<p ref={ref} className={cn("break-words whitespace-pre-wrap", !open && "line-clamp-6")}>
				{text}
			</p>
			{(open || long) && (
				<button
					type="button"
					aria-expanded={open}
					onClick={() => setOpen((was) => !was)}
					className="mt-1 rounded-[4px] text-[11.5px] text-muted-foreground outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring"
				>
					{open ? translate("Show less") : translate("Show more")}
				</button>
			)}
		</>
	);
};

/** One waiting message and what you can do with it. */
const QueuedBubble = ({
	message,
	now,
	busy,
	memory,
	worktree,
	waits,
	onSteer,
	onStart,
	onEdit,
	onRemove,
}: {
	message: QueuedMessage;
	now: Now;
	busy: boolean;
	/** What it says it waits for, such as the turn's end. */
	waits: string;
	/** Its place in the memory line, when it waits for memory. */
	memory: MemoryLine | null;
	/** What it says when it waits for the agent's worktree. */
	worktree: string | null;
	onSteer: () => void;
	onStart: () => void;
	onEdit: () => void;
	onRemove: () => void;
}) => {
	useI18n();
	const { text, files } = queuedLook(message);
	return (
		<li className="flex flex-col items-end gap-[5px]" aria-label={translate("Queued message")}>
			<div className="flex max-w-[max(80%,min(100%,24rem))] min-w-0 flex-col items-start rounded-xl border border-dashed border-scrollbar-thumb-hover px-3 py-[9px] text-[13px] leading-normal text-secondary-foreground">
				<QueuedText text={text} />
				{files > 0 && (
					<span className="mt-1 flex items-center gap-1 text-[11.5px] text-muted-foreground">
						<Paperclip aria-hidden className="size-[11px]" />
						{plural(files, "attachment")}
					</span>
				)}
			</div>
			{/* Its buttons go under what it waits on, together, where there's no room beside it. */}
			<div className="flex max-w-full flex-wrap items-center justify-end gap-1 text-[11.5px] text-muted-foreground">
				<span className="mr-1.5 inline-flex items-center gap-1">
					{memory ? (
						<MemoryStick
							aria-hidden
							className="size-[11px] shrink-0 text-status-busy-text"
							strokeWidth={2.2}
						/>
					) : (
						<Clock aria-hidden className="size-[11px] shrink-0" strokeWidth={2.2} />
					)}
					{memory?.text ?? worktree ?? waits}
				</span>
				<span className="ml-auto inline-flex shrink-0 items-center gap-1">
					{memory?.start ? (
						<button
							type="button"
							disabled={busy}
							onClick={onStart}
							className={NOW_BUTTON}
						>
							{translate("Start now")}
						</button>
					) : null}
					{now !== null && !memory && !worktree && (
						<Tooltip content={now === "interrupt" ? SKIP_WORDS.sendNowTip : null}>
							<button
								type="button"
								disabled={busy}
								onClick={onSteer}
								className={NOW_BUTTON}
							>
								{now === "interrupt" ? SKIP_WORDS.sendNow : translate("Steer now")}
							</button>
						</Tooltip>
					)}
					<button type="button" disabled={busy} onClick={onEdit} className={ACTION}>
						{translate("Edit")}
					</button>
					<button type="button" disabled={busy} onClick={onRemove} className={ACTION}>
						{translate("Remove")}
					</button>
				</span>
			</div>
		</li>
	);
};

/** The waiting messages, oldest first, or nothing when none wait. */
export const QueuedList = ({
	messages,
	now,
	pending,
	agent,
	onSteer,
	onStart,
	onEdit,
	onRemove,
}: {
	messages: readonly QueuedMessage[];
	/** How a message can go at once: Steer, Send now, or not at all. */
	now: Now;
	/** The messages an action is under way for. */
	pending: ReadonlySet<string>;
	/** The agent they're for, with its place in the memory line and its worktree. */
	agent: Pick<Agent, "usage" | "worktree" | "queued_switch" | "takes_messages">;
	onSteer: (message: QueuedMessage) => void;
	/** Starts the agent's messages that wait for memory now. */
	onStart: (message: QueuedMessage) => void;
	onEdit: (message: QueuedMessage) => void;
	onRemove: (message: QueuedMessage) => void;
}) => {
	useI18n();
	// Before the device's reading catches up, a message in the line is next.
	const text = waitingText(agent.usage?.waiting ?? { place: 1 });
	const forMemory = (message: QueuedMessage) =>
		waitsForMemory(message) && !waitsForWorktree(message, agent);
	const first = messages.find(forMemory);
	const list = useRef<HTMLUListElement>(null);
	// Whether the list sits at its newest message, where a new one keeps it.
	const atEnd = useRef(true);
	useLayoutEffect(() => {
		const box = list.current;
		if (box === null) atEnd.current = true;
		else if (atEnd.current) box.scrollTop = box.scrollHeight;
	}, [messages.length]);
	return messages.length === 0 ? null : (
		<div className={cn("pb-2 low:pb-1", COLUMN_ROOM)}>
			<LowFold label={translate("Queued messages")} count={messages.length}>
				<ul
					ref={list}
					aria-label={translate("Queued messages")}
					style={{ maxHeight: `${Math.round(QUEUED_SHARE * 100)}cqh` }}
					className={cn(COLUMN, "flex flex-col gap-2.5 overflow-y-auto py-0.5")}
					onScroll={(event) => {
						const box = event.currentTarget;
						atEnd.current = atQueueEnd(
							box.scrollHeight,
							box.clientHeight,
							box.scrollTop
						);
					}}
				>
					{messages.map((message) => (
						<QueuedBubble
							key={message.id}
							message={message}
							now={now}
							busy={pending.has(message.id)}
							memory={forMemory(message) ? { text, start: message === first } : null}
							worktree={
								waitsForWorktree(message, agent) ? worktreeWaitText(agent) : null
							}
							waits={queuedText(message, agent)}
							onSteer={() => onSteer(message)}
							onStart={() => onStart(message)}
							onEdit={() => onEdit(message)}
							onRemove={() => onRemove(message)}
						/>
					))}
				</ul>
			</LowFold>
		</div>
	);
};
