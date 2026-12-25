// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What a screen reader says while the app is open: an agent finished its
// turn, stopped with an error, or waits on you. Sighted, you'd see its dot,
// its card or its reply. Each is said once, as it happens. Text that streams
// in is never read out, only that the reply is there, with how it starts
// when you're in that conversation. What was so when the app opened, or
// comes in with a device as it reconnects, stays quiet, and so does an agent
// you snoozed, whose project you hid, or whose notifications don't reach you,
// as on the badge, unless you're in its conversation.

import type { Agent, AgentId, Timestamp } from "../bindings";
import type { DataSource } from "../data/source";
import { t } from "../i18n";
import { NOTICE_TEXT, promptNotice } from "../notices/inbox";
import { alertsFor } from "../notices/quiet";
import { arrivalText, newPrompts, waitingPrompts } from "../push/arrivals";
import { agentSynced } from "../status/reach";
import type { TimelineState } from "../timeline/apply";
import { sharedTimeline } from "../timeline/registry";
import { isReply } from "../timeline/turns";
import { countsCheck } from "./badge";
import { all, type ViewState } from "./replica";
import type { ViewStore } from "./store";

/** Something that just happened with an agent. */
export type News = {
	readonly agent: Agent;
	/** What happened, in the words of its kind of notice. */
	readonly what: string;
	/** What it asks of you, for a prompt. */
	readonly ask: string | null;
	/** Whether its turn ended, so its reply is there. */
	readonly replied: boolean;
};

/** Whether the agent was in a turn, which can end. One that starts up isn't yet. */
const inTurn = ({ activity }: Agent): boolean =>
	activity.state === "busy" ||
	activity.state === "busy_in_subagents" ||
	activity.state === "needs_input";

/** How the agent's turn ended, or null while it goes on or when you stopped it. */
const endOf = ({ activity }: Agent): "finished" | "error" | null => {
	switch (activity.state) {
		case "done_unread":
		case "idle":
		case "idle_cache_warm":
			return "finished";
		case "error":
			return "error";
		default:
			return null;
	}
};

/**
 * What happened between two views, the prompts first. An agent whose
 * notifications don't reach you is news only as `front`, the one whose
 * conversation you're in.
 */
export const newsBetween = (
	before: ViewState,
	view: ViewState,
	now: Timestamp,
	front: AgentId | null = null
): News[] => {
	if (before.tables.agent === view.tables.agent) return [];
	const { arrived } = newPrompts(waitingPrompts(before), view, now, front);
	const asks = arrived.map((arrival): News => ({
		agent: arrival.agent,
		what: NOTICE_TEXT[promptNotice(arrival.event?.kind)](),
		ask: arrival.event?.summary ? arrivalText(arrival).body : null,
		replied: false,
	}));
	const ends = all(view, "agent").flatMap((agent): News[] => {
		const was = before.tables.agent.get(agent.id);
		if (!was || was === agent || !inTurn(was)) return [];
		const end = endOf(agent);
		if (end === null || !agentSynced(view, agent.id, now)) return [];
		if (agent.id !== front && !alertsFor(view, agent, end)) return [];
		const what = end === "finished" ? NOTICE_TEXT.finished() : t("Stopped with an error");
		return [{ agent, what, ask: null, replied: end === "finished" }];
	});
	const news = [...asks, ...ends];
	if (news.length === 0) return news;
	const counting = countsCheck(view, now);
	return news.filter(({ agent }) => counting(agent));
};

/** The most of a reply that's read out, in characters. The rest is under its heading. */
const MOST_READ = 300;

/** A reply as words for the ear: no code blocks, links by their text, and no more than a few sentences. */
export const spokenReply = (markdown: string): string => {
	const words = markdown
		.replace(/^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^[ \t]*\1[^\n]*$|$(?![\s\S]))/gm, " ")
		.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/^[ \t]*(?:#+|>|[-*+]|\d+\.)[ \t]+/gm, "")
		.replace(/\*+|`+|~~/g, "")
		.replace(/\s+/g, " ")
		.trim();
	if (words.length <= MOST_READ) return words;
	const cut = words.slice(0, MOST_READ);
	return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), 1))}…`;
};

/** The reply the last turn ended with, or null when it said nothing. */
export const lastReply = ({
	rows,
	items,
}: Pick<TimelineState, "rows" | "items">): string | null => {
	for (let i = rows.length - 1; i >= 0; i--) {
		const item = items.get(rows[i]!);
		if (!item) continue;
		if (isReply(item)) return item.text;
		if (item.kind === "user_message" && item.delivery !== "steer") return null;
	}
	return null;
};

/**
 * What to say of it, such as "Release checklist. Asking for permission. Run
 * `cargo publish`", with the reply when you're in that conversation.
 */
export const newsText = (news: News, reply: string | null = null): string =>
	[news.agent.title, news.what, news.ask, news.replied && reply ? spokenReply(reply) : null]
		.map((part) => part?.trim().replace(/\.$/, ""))
		.filter(Boolean)
		.join(". ");

/** The end of a reply can come in just after its agent says it's done. */
export const REPLY_MS = 300;

/**
 * Says what happens from now on, a line for each. `front` is the agent in
 * front of you, whose timeline is open. Returns a function that stops.
 */
export const watchNews = ({
	source,
	view,
	front,
	say,
	now = Date.now,
}: {
	source: DataSource;
	view: ViewStore;
	front: () => AgentId | null;
	say: (lines: readonly string[]) => void;
	now?: () => Timestamp;
}): (() => void) => {
	const timers = new Set<ReturnType<typeof setTimeout>>();
	const lineOf = (news: News): string => {
		const { id } = news.agent;
		return newsText(
			news,
			id === front() ? lastReply(sharedTimeline(source, id).store.getState()) : null
		);
	};
	const stop = view.subscribe((state, before) => {
		if (before.status.state !== "ready" || state.view === before.view) return;
		const news = newsBetween(before.view, state.view, now(), front());
		if (news.length === 0) return;
		const timer = setTimeout(() => {
			timers.delete(timer);
			say(news.map(lineOf));
		}, REPLY_MS);
		timers.add(timer);
	});
	return () => {
		stop();
		for (const timer of timers) clearTimeout(timer);
	};
};
