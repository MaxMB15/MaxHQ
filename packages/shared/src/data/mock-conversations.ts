// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What a search across conversations finds in the sample build, matched
// near the way maxd matches: every word or quoted phrase in one message,
// without case or accents.

import type {
	AgentId,
	ConversationHit,
	ConversationSearch,
	ExcerptSpan,
	TimelineItem,
} from "../bindings";
import { fold } from "../lib/words";
import { OBJECT_MARK } from "../pills/draft";

const MAX_HITS = 30;
const MAX_PER_AGENT = 3;
/** How much of a message an excerpt shows, and how much of it goes before the match. */
const EXCERPT = 180;
const LEAD = 32;

const LETTER = /[\p{L}\p{N}]/u;

/** The words and quoted phrases of a query, folded. */
const termsOf = (query: string): string[] =>
	query
		.split('"')
		.flatMap((part, at) => {
			const plain = fold(part).folded.trim();
			return at % 2 === 1 ? [plain.replace(/\s+/g, " ")] : plain.split(/\s+/);
		})
		.filter((term) => term !== "");

/** What you or the agent said in an item, as plain text, or null. */
const saidIn = (item: TimelineItem): { text: string; by: ConversationHit["by"] } | null => {
	const plain = (text: string) => text.replaceAll(OBJECT_MARK, "").replace(/\s+/g, " ").trim();
	switch (item.kind) {
		case "user_message":
			return item.delivery === "queued" || item.delivery === "canceled"
				? null
				: { text: plain(item.text), by: "user" };
		case "assistant_message":
			return item.streaming ? null : { text: plain(item.text), by: "agent" };
		default:
			return null;
	}
};

const hitIn = (agent: AgentId, item: TimelineItem, terms: readonly string[]) => {
	const said = saidIn(item);
	if (said === null) return null;
	const { folded, from } = fold(said.text);
	const spots = terms.map((term) => folded.indexOf(term));
	if (spots.includes(-1)) return null;
	const source = (at: number, term: string) => ({
		start: from[at]!,
		end: from[at + term.length - 1]! + 1,
	});
	const marks = terms.flatMap((term) => {
		const found: { start: number; end: number }[] = [];
		for (let at = folded.indexOf(term); at !== -1; at = folded.indexOf(term, at + term.length))
			found.push(source(at, term));
		return found;
	});
	const first = marks.reduce((a, b) => (b.start < a.start ? b : a));
	const from0 = Math.max(0, first.start - LEAD);
	const to = Math.min(said.text.length, from0 + EXCERPT);
	const excerpt: ExcerptSpan[] = [];
	for (let at = from0; at < to; at++) {
		const hit = marks.some((mark) => at >= mark.start && at < mark.end);
		const last = excerpt.at(-1);
		if (last?.hit === hit) last.text += said.text[at];
		else excerpt.push({ text: said.text[at]!, hit });
	}
	if (from0 > 0) excerpt.unshift({ text: "… ", hit: false });
	if (to < said.text.length) excerpt.push({ text: " …", hit: false });
	const starts = spots.every((at) => at === 0 || !LETTER.test(folded[at - 1]!));
	const found: ConversationHit = {
		agent,
		item: item.id,
		at: item.started_at,
		by: said.by,
		fit: folded.includes(terms.join(" ")) && starts ? "phrase" : starts ? "words" : "inside",
		excerpt,
		text: said.text.slice(first.start, first.end),
		position: first.start,
	};
	return found;
};

const FIT = { phrase: 2, words: 1, inside: 0 };

/** Searches the sample conversations of one device's agents. */
export const searchMockConversations = (
	agents: readonly { readonly agent: AgentId; readonly items: readonly TimelineItem[] }[],
	query: string
): ConversationSearch => {
	const terms = termsOf(query);
	const found =
		terms.length === 0
			? []
			: agents.flatMap(({ agent, items }) =>
					items
						.flatMap((item) => hitIn(agent, item, terms) ?? [])
						.sort((a, b) => FIT[b.fit] - FIT[a.fit] || (b.at ?? 0) - (a.at ?? 0))
				);
	const given = new Map<AgentId, number>();
	const hits = found
		.sort((a, b) => FIT[b.fit] - FIT[a.fit] || (b.at ?? 0) - (a.at ?? 0))
		.filter((hit) => {
			const count = (given.get(hit.agent) ?? 0) + 1;
			given.set(hit.agent, count);
			return count <= MAX_PER_AGENT;
		})
		.slice(0, MAX_HITS);
	return {
		hits,
		more: hits.length < found.length,
		unread: 0,
		left_out: 0,
		older_left_out: false,
		replaced: false,
	};
};
