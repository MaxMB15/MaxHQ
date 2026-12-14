// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The run gate a push asked to show. A tap on a push about a run that waits
// for your review opens the inbox, which scrolls to that gate's card and
// marks it for a moment, so it's clear which one the push meant. The mark
// fades on its own, and a gate that went meanwhile is just not found.

import { createStore } from "zustand";

import type { RunGateId } from "@maxhq/shared/bindings";

/** How long the card stays marked after a push opened it. */
export const FOCUS_MS = 4_000;

/** The gate asked for, and when, or none. */
export type GateFocus = { readonly gate: RunGateId; readonly at: number } | null;

export const gateFocus = createStore<{ readonly focus: GateFocus }>(() => ({ focus: null }));

/** Asks the inbox to show `gate`'s card. */
export const focusGate = (gate: RunGateId, now: number = Date.now()): void =>
	gateFocus.setState({ focus: { gate, at: now } });

/**
 * Whether `gate`'s card shows marked. The inbox clears the focus once
 * FOCUS_MS has passed, so a focus that's set is fresh.
 */
export const isFocused = (focus: GateFocus, gate: RunGateId): boolean =>
	focus !== null && focus.gate === gate;

/**
 * Where in the inbox's list the asked-for gate's card is, or null when it
 * isn't there, as after its run moved on. `keys` are the list's entries'
 * keys, and a gate's entry is keyed by `gateKey`.
 */
export const focusIndex = (focus: GateFocus, keys: readonly string[]): number | null => {
	if (focus === null) return null;
	const at = keys.indexOf(gateKey(focus.gate));
	return at < 0 ? null : at;
};

/** The key of a gate's entry in the inbox's list. */
export const gateKey = (gate: RunGateId): string => `gate:${gate}`;
