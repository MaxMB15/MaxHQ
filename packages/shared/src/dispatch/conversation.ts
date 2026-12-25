// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What the dispatcher's conversation shows on every client: what was said,
// what it asks, and what went wrong. Its reading and tool calls stay in the
// agent's own view. Also the short hints around it.

import type { Agent, TimelineItem } from "../bindings";
import { t } from "../i18n";

/** The kinds of item the conversation shows. */
export const CONVERSATION_KINDS: ReadonlySet<TimelineItem["kind"]> = new Set<TimelineItem["kind"]>([
	"user_message",
	"assistant_message",
	"question",
	"approval",
	"error",
	"notice",
	"limit_wait",
	"dispatcher_action",
	"dispatcher_step",
]);

/** Whether the conversation shows an item. */
export const inConversation = (item: TimelineItem): boolean => CONVERSATION_KINDS.has(item.kind);

/** The items the conversation shows, oldest first. */
export const conversationItems = (
	rows: readonly string[],
	items: ReadonlyMap<string, TimelineItem>
): TimelineItem[] =>
	rows
		.map((id) => items.get(id))
		.filter((i): i is TimelineItem => i !== undefined && inConversation(i));

const WORKING = new Set<Agent["activity"]["state"]>([
	"starting",
	"busy",
	"busy_in_subagents",
	"waiting",
]);

/** Whether the dispatcher is working on what you asked. */
export const isWorking = (agent: Agent): boolean => WORKING.has(agent.activity.state);

/** Under the conversation while the dispatcher works. */
export const WORKING_HINT = "The dispatcher is working";

/** Under the conversation, or in place of one, while a request waits for its files. */
export const WAITING_HINT = "Sends when the files are ready";

/** In place of a conversation: one on its way, or what your next request does. */
export const noConversationHint = (busy: boolean): string =>
	busy ? t("Starting the dispatcher") : t("What you ask next starts a new conversation.");

/** Where the dispatcher is out of sight while a plan of its waits for your confirm. */
export const PLAN_WAITS = "A plan waits on you";

/** Next to a plan's Confirm. */
export const CONFIRM_HINT = "Nothing runs until you confirm.";
