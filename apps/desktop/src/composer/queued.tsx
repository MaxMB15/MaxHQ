// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The messages waiting for the turn to end, as dashed bubbles above the
// composer. Each can still go into the turn now, or past the prompts that
// wait on you, come back for editing, or be taken back. One that waits for
// memory says its place in line, and the first of them can start now.

import { Clock, MemoryStick, Paperclip } from "lucide-react";

import { plural } from "@maxhq/shared/status/format";

import { Tooltip } from "@/components/ui/tooltip";
import { waitsForMemory } from "@maxhq/shared/agent-limits/actions";
import { waitingText } from "@maxhq/shared/agent-limits/usage";
import { SKIP_WORDS } from "@maxhq/shared/agent-view/dismiss";
import type { MemoryWait } from "@maxhq/shared/bindings";
import { type QueuedMessage, nowMode, queuedLook } from "@maxhq/shared/composer/send";
import { t as translate, useI18n } from "@maxhq/shared/i18n";

/** How a waiting message can go at once, if it can. */
type Now = ReturnType<typeof nowMode>;

const ACTION =
	"h-[22px] rounded-[5px] px-[7px] text-[11.5px] text-secondary-foreground outline-none hover:bg-border hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";

const NOW_BUTTON =
	"h-[22px] rounded-[5px] border border-input bg-secondary px-2 text-[11.5px] text-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";

/** What a message waiting for memory says, and whether it can start now. */
type MemoryLine = { readonly text: string; readonly start: boolean };

/** One waiting message and what you can do with it. */
const QueuedBubble = ({
	message,
	now,
	busy,
	memory,
	onSteer,
	onStart,
	onEdit,
	onRemove,
}: {
	message: QueuedMessage;
	now: Now;
	busy: boolean;
	/** Its place in the memory line, when it waits for memory. */
	memory: MemoryLine | null;
	onSteer: () => void;
	onStart: () => void;
	onEdit: () => void;
	onRemove: () => void;
}) => {
	useI18n();
	const { text, files } = queuedLook(message);
	return (
		<li className="flex flex-col items-end gap-[5px]" aria-label={translate("Queued message")}>
			<div className="max-w-[80%] rounded-xl border border-dashed border-scrollbar-thumb-hover px-3 py-[9px] text-[13px] leading-normal whitespace-pre-wrap text-secondary-foreground">
				{text}
				{files > 0 && (
					<span className="mt-1 flex items-center gap-1 text-[11.5px] text-muted-foreground">
						<Paperclip aria-hidden className="size-[11px]" />
						{plural(files, "attachment")}
					</span>
				)}
			</div>
			<div className="flex items-center gap-1 text-[11.5px] text-muted-foreground">
				{memory ? (
					<>
						<MemoryStick
							aria-hidden
							className="size-[11px] shrink-0 text-status-busy-text"
							strokeWidth={2.2}
						/>
						<span className="mr-1.5">{memory.text}</span>
						{memory.start ? (
							<button
								type="button"
								disabled={busy}
								onClick={onStart}
								className={NOW_BUTTON}
							>
								{translate("Start now")}
							</button>
						) : null}
					</>
				) : (
					<>
						<Clock aria-hidden className="size-[11px]" strokeWidth={2.2} />
						<span className="mr-1.5">
							{translate("Queued, sends when this turn ends")}
						</span>
					</>
				)}
				{now !== null && !memory && (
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
			</div>
		</li>
	);
};

/** The waiting messages, oldest first, or nothing when none wait. */
export const QueuedList = ({
	messages,
	now,
	pending,
	wait,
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
	/** The agent's place in the memory line, as its device last said. */
	wait: MemoryWait | null;
	onSteer: (message: QueuedMessage) => void;
	/** Starts the agent's messages that wait for memory now. */
	onStart: (message: QueuedMessage) => void;
	onEdit: (message: QueuedMessage) => void;
	onRemove: (message: QueuedMessage) => void;
}) => {
	useI18n();
	// Before the device's reading catches up, a message in the line is next.
	const text = waitingText(wait ?? { place: 1 });
	const first = messages.find(waitsForMemory);
	return messages.length === 0 ? null : (
		<ul aria-label={translate("Queued messages")} className="mb-2.5 flex flex-col gap-2.5">
			{messages.map((message) => (
				<QueuedBubble
					key={message.id}
					message={message}
					now={now}
					busy={pending.has(message.id)}
					memory={waitsForMemory(message) ? { text, start: message === first } : null}
					onSteer={() => onSteer(message)}
					onStart={() => onStart(message)}
					onEdit={() => onEdit(message)}
					onRemove={() => onRemove(message)}
				/>
			))}
		</ul>
	);
};
