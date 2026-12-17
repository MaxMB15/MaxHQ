// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What going back to a message would do, read from the sample timelines the
// way maxd reads a real one, so the dialog has every kind of thing to show.
// It looks at a command's start only, which is enough for the samples.

import type {
	Agent,
	RewindCounts,
	RewindItem,
	RewindList,
	RewindPlan,
	RewindStays,
	TimelineItem,
	Timestamp,
	TurnId,
} from "../bindings";

/** The refusals the samples can run into, in maxd's words. */
const NO_TURN = "MaxHQ doesn't have that message any more. Go back to a newer one.";
const NO_MESSAGE = "No message started that turn. Go back to one of your messages.";
const WORKING = "This agent is working. Wait for its turn to end or stop it first.";

/** Whether the item is a message that started a turn. */
const starts = (item: TimelineItem): boolean =>
	item.parent === null && item.kind === "user_message" && item.delivery === "sent";

/** Where the turn's message is in `items`. Throws the reason when there's none to go back to. */
export const rewindPoint = (items: readonly TimelineItem[], turn: TurnId): number => {
	if (!items.some((item) => item.turn === turn)) throw new Error(NO_TURN);
	const at = items.findIndex((item) => item.turn === turn && starts(item));
	if (at < 0) throw new Error(NO_MESSAGE);
	return at;
};

const listed = (
	items: readonly TimelineItem[],
	line: (item: TimelineItem) => string | null
): RewindList => {
	const found = items.flatMap((item): RewindItem[] => {
		const text = item.status === "completed" ? line(item) : null;
		return text === null ? [] : [{ item: item.id, text }];
	});
	return { count: found.length, items: found };
};

const ran = (item: TimelineItem, start: string): string | null =>
	item.kind === "command" && item.command.startsWith(start) ? item.command : null;

const called = (item: TimelineItem, own: boolean): string | null =>
	item.kind === "tool_call" && item.server !== null && (item.server === "maxhq") === own
		? `${item.server}: ${item.name}`
		: null;

const staysOf = (gone: readonly TimelineItem[], agent: Agent): RewindStays => {
	const edits = [
		...new Map(
			gone.flatMap((item) =>
				item.kind === "file_change" && item.status === "completed"
					? item.changes.map((change): [string, RewindItem] => [
							change.path,
							{ item: item.id, text: change.path },
						])
					: []
			)
		).values(),
	];
	const at = (outside: boolean): RewindList => {
		const found = edits.filter((edit) => edit.text.startsWith("/") === outside);
		return { count: found.length, items: found };
	};
	const running = agent.running ?? null;
	return {
		commands: listed(gone, (item) => (item.kind === "command" ? item.command : null)),
		commits: listed(gone, (item) => ran(item, "git commit")),
		pushes: listed(gone, (item) => ran(item, "git push")),
		pulls: listed(gone, (item) => ran(item, "gh pr create")),
		messages: listed(gone, (item) => called(item, true)),
		tools: listed(gone, (item) => called(item, false)),
		subagents: listed(gone, (item) => (item.kind === "subagent" ? item.description : null)),
		files: at(false),
		outside: at(true),
		...(running && running.count > 0 ? { running } : {}),
		running_stops: agent.vendor !== "codex" && running !== null && running.count > 0,
	};
};

/** How many replies and messages are in `gone`, with the message itself left out. */
const sizeOf = (gone: readonly TimelineItem[]) => ({
	replies: new Set(gone.flatMap((item) => (item.kind === "assistant_message" ? [item.turn] : [])))
		.size,
	messages: gone.filter(starts).length - 1,
});

/** What taking `agent` back to just before the message that started `turn` would do. */
export const mockRewind = (
	agent: Agent,
	items: readonly TimelineItem[],
	turn: TurnId
): RewindPlan => {
	const state = agent.activity.state;
	if (state === "busy" || state === "busy_in_subagents") throw new Error(WORKING);
	const at = rewindPoint(items, turn);
	const message = items[at];
	const gone = items.slice(at);
	const copies = agent.vendor === "claude" || agent.vendor === "codex";
	const session = !items.slice(0, at).some(starts) ? "fresh" : copies ? "copy" : "summary";
	return {
		text: message?.kind === "user_message" ? message.text : "",
		refs: message?.kind === "user_message" ? (message.refs ?? []) : [],
		attachments: message?.kind === "user_message" ? message.attachments : [],
		...sizeOf(gone),
		session,
		asks_again: session === "copy" && agent.session !== null,
		stays: staysOf(gone, agent),
	};
};

/** How much of what the agent did stayed, for the line where it went back. */
const countsOf = (stays: RewindStays): RewindCounts => ({
	commands: stays.commands.count,
	commits: stays.commits.count,
	pushes: stays.pushes.count,
	pulls: stays.pulls.count,
	messages: stays.messages.count,
	tools: stays.tools.count,
	subagents: stays.subagents.count,
	files: stays.files.count,
	outside: stays.outside.count,
});

/** The sample timeline split at the message, with the line that says it went back. */
export const mockWentBack = (
	items: readonly TimelineItem[],
	turn: TurnId,
	plan: RewindPlan,
	now: Timestamp
): { kept: TimelineItem[]; gone: TimelineItem[]; marker: TimelineItem } => {
	const at = rewindPoint(items, turn);
	const message = items[at]!;
	// A new session waits for your next message to bring it the rest.
	const waits = plan.session === "summary";
	return {
		kept: items.slice(0, at),
		gone: items.slice(at),
		marker: {
			id: `${message.id}:rewind-${now}`,
			agent: message.agent,
			turn: null,
			parent: null,
			ordinal: 0,
			status: waits ? "pending" : "completed",
			started_at: now,
			completed_at: waits ? null : now,
			kind: "rewind",
			replies: plan.replies,
			messages: plan.messages + 1,
			session: plan.session,
			stays: countsOf(plan.stays),
			undo: true,
			open: false,
		},
	};
};
