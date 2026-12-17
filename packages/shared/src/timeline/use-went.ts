// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Whether a quote points at a row that left when you took the agent back,
// so its pill says so instead of looking for it.

import { useCallback, useSyncExternalStore } from "react";

import type { AgentId } from "../bindings";
import type { QuoteRef } from "../pills/draft";
import type { TimelineStore } from "./store";

const NO_STORE = () => () => {};

/**
 * Whether the row a quote came from left `agent`'s timeline. A quote of
 * another agent may name the same row, as a fork's copy does, so it never
 * counts.
 */
export const useQuoteWent = (
	timeline: TimelineStore | undefined,
	agent: AgentId | undefined,
	quote: Pick<QuoteRef, "agent" | "item">
): boolean =>
	useSyncExternalStore(
		timeline?.subscribe ?? NO_STORE,
		useCallback(
			() => quote.agent === agent && (timeline?.getState().went.has(quote.item) ?? false),
			[timeline, agent, quote]
		)
	);
