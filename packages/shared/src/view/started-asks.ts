// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What the agents a lead started wait on you for, shown over the lead's
// composer so you can answer without leaving it: the ones it started, the
// ones those started and so on, and their sub-agents. One prompt shows at a
// time, the longest waiting first. While the lead itself waits on you, its
// own prompt comes first and these stay one line with nothing to answer.
//
// Folding them puts the prompts there are now away, and the next one opens
// them again. That's kept with the lead while the app runs.

import { useMemo } from "react";

import { isAction, isPutOff } from "../actions/actions";
import { useKept } from "../agent-view/kept";
import type { Agent, AgentId, AttentionEvent, AttentionId, Timestamp } from "../bindings";
import { formatNumber, t } from "../i18n";
import { useNow } from "../lib/clock";
import { all, type ViewState } from "./replica";
import { attentionOf } from "./select";

/** A prompt, and the agent it's from. */
export type StartedAsk = { readonly agent: Agent; readonly event: AttentionEvent };

/**
 * How long a card that comes up takes no click, so one meant for the card
 * it replaced, or for what was there before, doesn't answer it.
 */
export const ASK_PAUSE_MS = 500;

/** Whether `lead` started the agent, or started one that did. A sub-agent counts as started by its lead. */
const startedUnder = (view: ViewState, agent: Agent, lead: AgentId): boolean => {
	const seen = new Set<AgentId>();
	for (let at: Agent | undefined = agent; at !== undefined && !seen.has(at.id);) {
		seen.add(at.id);
		const by: AgentId | null =
			at.parent ?? (at.origin?.by.kind === "agent" ? at.origin.by.agent : null);
		if (by === lead) return true;
		at = by === null ? undefined : view.tables.agent.get(by);
	}
	return false;
};

/** Every prompt that waits on you at `now`, the longest waiting first. */
const openAsks = (view: ViewState, now: Timestamp): StartedAsk[] =>
	all(view, "attention")
		.flatMap((event) => {
			const agent = view.tables.agent.get(event.agent);
			if (!agent) return [];
			const waits = isAction(event)
				? !isPutOff(event, now)
				: Boolean(event.away) || attentionOf(view, agent)?.id === event.id;
			return waits ? [{ agent, event }] : [];
		})
		.sort(
			(a, b) =>
				a.event.created_at - b.event.created_at || a.event.id.localeCompare(b.event.id)
		);

/** What a lead's own view shows of the prompts around it. */
export type LeadAsks = {
	/** Those of the agents it started, the longest waiting first. */
	readonly asks: readonly StartedAsk[];
	/** Whether the lead waits on you too, which comes first. */
	readonly held: boolean;
};

/**
 * The prompts `lead`'s view shows at `now`. `first` is set while that view
 * shows something else of the lead's to answer, such as a dispatcher's plan.
 */
export const leadAsks = (
	view: ViewState,
	lead: AgentId,
	now: Timestamp,
	first = false
): LeadAsks => {
	const open = openAsks(view, now);
	return {
		asks: open.filter(({ agent }) => agent.id !== lead && startedUnder(view, agent, lead)),
		held: first || open.some(({ agent }) => agent.id === lead),
	};
};

/** What you did with a lead's prompts. */
export type AsksHandled = {
	/** The ones you put away. */
	readonly away: readonly AttentionId[];
	/** The one you went to, or null for the first that isn't put away. */
	readonly at: AttentionId | null;
};

export const NOTHING_HANDLED: AsksHandled = { away: [], at: null };

/** Which prompt shows, or null while they're one line: all put away, or behind the lead's own. */
export const shownAsk = ({ asks, held }: LeadAsks, { away, at }: AsksHandled): number | null => {
	const fresh = asks.findIndex(({ event }) => !away.includes(event.id));
	if (held || fresh < 0) return null;
	const picked = asks.findIndex(({ event }) => event.id === at);
	return picked < 0 ? fresh : picked;
};

/** After you put every prompt there is now away. */
export const allPutAway = ({ asks }: LeadAsks): AsksHandled => ({
	away: asks.map(({ event }) => event.id),
	at: null,
});

/** After you went to the prompt at `index`, which no longer counts as put away, so it stays when the rest go. */
export const wentTo = ({ asks }: LeadAsks, handled: AsksHandled, index: number): AsksHandled => {
	const at = asks[index]?.event.id ?? null;
	return { away: handled.away.filter((id) => id !== at), at };
};

/** The one line the prompts fold into. */
export const asksLine = ({ asks, held }: LeadAsks): string => {
	const names = [...new Set(asks.map(({ agent }) => agent.title))].join(" · ");
	return held
		? t("Answer this agent first. Also waiting: {{names}}", { names })
		: t("Waiting on you: {{names}}", { names });
};

/** Where a prompt sits among them, such as "1 of 3". */
export const askPlace = (index: number, total: number): string =>
	t("{{at}} of {{total}}", { at: formatNumber(index + 1), total: formatNumber(total) });

/** The prompts a lead's view shows, and what you can do with them. */
export type StartedAsks = LeadAsks & {
	/** Which one shows, or null while they're one line. */
	readonly index: number | null;
	/** Makes them one line until another prompt comes. */
	readonly fold: () => void;
	/** Shows them again, from the first. */
	readonly open: () => void;
	/** Shows the one at `index`. */
	readonly go: (index: number) => void;
};

/** The prompts of the agents `lead` started, for its own view. `first` as for `leadAsks`. */
export const useStartedAsks = (view: ViewState, lead: AgentId, first = false): StartedAsks => {
	const now = useNow(60_000);
	const [handled, setHandled] = useKept<AsksHandled>(`started-asks:${lead}`, NOTHING_HANDLED);
	const shown = useMemo(() => leadAsks(view, lead, now, first), [view, lead, now, first]);
	return {
		...shown,
		index: shownAsk(shown, handled),
		fold: () => setHandled(allPutAway(shown)),
		open: () => setHandled(NOTHING_HANDLED),
		go: (index) => setHandled(wentTo(shown, handled, index)),
	};
};
