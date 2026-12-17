// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Quotes, command output, visuals and text on their way to an agent's
// composer, from Add to chat, the timeline's menu, a command you ran with
// `!`, a drop on the agent in the sidebar or comments on its changes, and
// the message you took the agent back to. A draft lives in its composer,
// so each waits here until that composer takes it: right away when it's
// mounted, or when it mounts.

import type { AgentId } from "../bindings";
import type { OutputRef, QuoteRef, SessionRef } from "./draft";
import type { SentInput } from "./sent";
import type { VisualTransfer } from "../visuals/transfer";

/** What an inbound quote holds, one at most. */
type Inbound = {
	readonly quote: QuoteRef | OutputRef | SessionRef;
	readonly visual: VisualTransfer;
	/** Markdown that goes after the draft, as if you typed it there. */
	readonly text: string;
	/**
	 * The message you took the agent back to, which goes before the draft,
	 * or null to take it out again after an undo.
	 */
	readonly rewound: SentInput | null;
};

type Only<K extends keyof Inbound> = Pick<Inbound, K> & {
	readonly [Other in Exclude<keyof Inbound, K>]?: undefined;
};

/** One quote, output, visual, text or message for a composer, or only the focus to take. */
export type InboundQuote = (
	Only<"quote"> | Only<"visual"> | Only<"text"> | Only<"rewound"> | Only<never>
) & {
	/** Whether the composer takes the focus as it adds the pill. */
	readonly focus: boolean;
};

/** The quotes and visuals waiting for each agent's composer. */
export type QuoteInbox = {
	/** Queues a quote, a command's output or a session for an agent's composer, and tells it. */
	readonly send: (
		agent: AgentId,
		quote: QuoteRef | OutputRef | SessionRef,
		focus: boolean
	) => void;
	/** Queues a visual for an agent's composer, and tells it. */
	readonly sendVisual: (agent: AgentId, visual: VisualTransfer, focus: boolean) => void;
	/** Queues Markdown for the end of an agent's draft, and tells its composer. */
	readonly sendText: (agent: AgentId, text: string, focus: boolean) => void;
	/**
	 * Puts the message you took an agent back to in its composer, or takes
	 * it out with null. The composer takes the focus unless `focus` is off.
	 */
	readonly sendRewound: (agent: AgentId, message: SentInput | null, focus?: boolean) => void;
	/** Has an agent's composer take the focus, such as one whose agent was just made. */
	readonly focus: (agent: AgentId) => void;
	/** Takes the quotes waiting for an agent, oldest first. */
	readonly take: (agent: AgentId) => InboundQuote[];
	/** Hears each quote sent to an agent. Returns the undo. */
	readonly watch: (agent: AgentId, listener: () => void) => () => void;
};

export const createQuoteInbox = (): QuoteInbox => {
	const waiting = new Map<AgentId, InboundQuote[]>();
	const listeners = new Map<AgentId, Set<() => void>>();

	const queue = (agent: AgentId, inbound: InboundQuote) => {
		const waits = waiting.get(agent) ?? [];
		waits.push(inbound);
		waiting.set(agent, waits);
		for (const listener of [...(listeners.get(agent) ?? [])]) listener();
	};

	return {
		send: (agent, quote, focus) => queue(agent, { quote, focus }),
		sendVisual: (agent, visual, focus) => queue(agent, { visual, focus }),
		sendText: (agent, text, focus) => queue(agent, { text, focus }),
		sendRewound: (agent, rewound, focus = true) => queue(agent, { rewound, focus }),
		focus: (agent) => queue(agent, { focus: true }),
		take: (agent) => {
			const queue = waiting.get(agent) ?? [];
			waiting.delete(agent);
			return queue;
		},
		watch: (agent, listener) => {
			const set = listeners.get(agent) ?? new Set();
			set.add(listener);
			listeners.set(agent, set);
			return () => {
				set.delete(listener);
				if (set.size === 0 && listeners.get(agent) === set) listeners.delete(agent);
			};
		},
	};
};

/** The window's inbox, which the timeline, the sidebar and every composer share. */
export const quoteInbox: QuoteInbox = createQuoteInbox();
