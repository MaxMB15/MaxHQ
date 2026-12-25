// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Offers to compact a large conversation before you go on with it, once its
// vendor no longer has it cached. It shows when you focus the composer or
// type in it, once until the agent works again, and compacts only when you
// say so.

import { useState } from "react";

import { keep, keptValue } from "../agent-view/kept";
import type { Agent, AgentId, Timestamp, UserInput } from "../bindings";
import { t } from "../i18n";
import { agentMark, type KindMark } from "../status/agent-kind";
import { formatTokens } from "../status/format";
import type { TimelineState } from "../timeline/apply";
import type { TimelineStore } from "../timeline/store";
import type { ViewState } from "../view/replica";
import type { ViewStore } from "../view/store";
import { agentCommands } from "./commands";

/**
 * The size from which a cold conversation is worth compacting, in tokens.
 *
 * Compacting doesn't save the first full read: the CLI reads the whole
 * conversation once at full price to sum it up, as your next message would.
 * What it saves is every step after that, which reads the summary from the
 * cache rather than all of it. A cached read costs a tenth of a full one or
 * less, a twentieth on many models, so with 200k tokens a step saves what
 * some 8k tokens cost, and writing the summary and caching it costs about
 * 100k. That's a dozen steps, which one working turn makes. At 100k it's
 * more than thirty, which is rarely worth the detail a summary drops. A
 * model with a 200k window compacts by itself before it gets here.
 */
export const OFFER_COMPACT_FROM = 200_000;

/** How long a conversation stays cached at most, as a rule, where nothing says when it ends, in milliseconds. */
const LONGEST_CACHE_MS = 60 * 60_000;

/** The slash command both CLIs compact with. */
const COMPACT = "compact";

/** The message that compacts an agent's conversation. */
export const COMPACT_INPUT: UserInput = { text: `/${COMPACT}`, attachments: [] };

/** Whether the agent's turn is over and nothing waits to go on by itself. */
const isIdle = ({ activity }: Agent): boolean =>
	activity.state === "idle" || activity.state === "idle_cache_warm";

/** Who an agent's requests go to, a cloud service or a local model included. */
const servedBy = ({ tables }: ViewState, agent: Agent) =>
	agentMark(agent, tables.account, tables.model_server);

/** Whose full read costs more than a cached one, in a CLI that can compact. A local model's has no price. */
const PRICED: ReadonlySet<KindMark> = new Set(["claude", "codex", "cloud"]);

/**
 * Whether the vendor let go of an idle agent's conversation. Claude
 * Code says how long its cache lasts, while it runs. For anything else the
 * end of the cache is a guess, so a long one has to have passed.
 */
const isCold = (view: ViewState, agent: Agent, now: Timestamp): boolean => {
	const { activity } = agent;
	const told = servedBy(view, agent) === "claude" && agent.link.state === "live" && !agent.asleep;
	if (!told) return now - agent.last_activity_at >= LONGEST_CACHE_MS;
	return activity.state === "idle_cache_warm" ? activity.warm_until <= now : true;
};

/** Whether the conversation was compacted and the agent has done nothing since. */
const justCompacted = ({ rows, items }: Pick<TimelineState, "rows" | "items">): boolean => {
	for (let at = rows.length - 1; at >= 0; at -= 1) {
		const kind = items.get(rows[at]!)?.kind;
		if (kind === "compaction") return true;
		if (kind === "assistant_message") return false;
	}
	return false;
};

/**
 * How many tokens an agent's conversation holds, when it's idle, cold and
 * large enough to offer to compact it, and its CLI can. Null otherwise. Its
 * context can still count what a compaction just took out, so that never
 * counts as large.
 */
export const compactOffer = (
	view: ViewState,
	agent: Agent,
	timeline: Pick<TimelineState, "rows" | "items">,
	now: Timestamp
): number | null => {
	const tokens = agent.context?.used_tokens ?? 0;
	const { commands } = agentCommands(view, agent.id);
	return tokens >= OFFER_COMPACT_FROM &&
		isIdle(agent) &&
		agent.parent === null &&
		PRICED.has(servedBy(view, agent)) &&
		isCold(view, agent, now) &&
		!justCompacted(timeline) &&
		commands?.some(({ name, run }) => name === COMPACT && run === "text")
		? tokens
		: null;
};

/** What the offer says, such as "This conversation is 310k tokens and no longer cached. Compact first?". */
export const compactOfferText = (tokens: number): string =>
	t("This conversation is {{tokens}} tokens and no longer cached. Compact first?", {
		tokens: formatTokens(tokens),
	});

/** An agent's offer to compact, for its composer. */
export type CompactOffer = {
	/** How many tokens the conversation holds, or null while there's nothing to offer. */
	readonly tokens: number | null;
	/** Hears each time you focus the composer or type in it. */
	readonly onUse: () => void;
	/** Takes the offer away until the conversation goes cold again. */
	readonly close: () => void;
};

/** Which cold stretch of an agent's the offer was last made in, by when the agent last did something. */
const offeredKey = (agent: AgentId): string => `compact-offer:${agent}`;

/** The offer to compact `agent`'s conversation, made once each time it goes cold. */
export const useCompactOffer = (
	store: ViewStore,
	agent: Agent,
	timeline: TimelineStore
): CompactOffer => {
	const [offer, setOffer] = useState<{ since: Timestamp; tokens: number } | null>(null);
	const since = agent.last_activity_at;
	const onUse = () => {
		if (keptValue<Timestamp | null>(offeredKey(agent.id), null) === since) return;
		const tokens = compactOffer(store.getState().view, agent, timeline.getState(), Date.now());
		if (tokens === null) return;
		keep(offeredKey(agent.id), since);
		setOffer({ since, tokens });
	};
	return {
		tokens: offer?.since === since && isIdle(agent) ? offer.tokens : null,
		onUse,
		close: () => setOffer(null),
	};
};
