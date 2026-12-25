// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The resets you noted on a device's Claude accounts, one note for each
// account. The device's `maxd` keeps them with its settings, so its reminder
// before one expires reaches your phone while the app is closed.

import {
	type AccountId,
	CLAUDE_RESETS_SINCE,
	type DeviceId,
	type ResetNote,
	type Timestamp,
} from "../bindings";
import type { ViewState } from "../view/replica";
import { linkForDevice } from "../view/select";

/**
 * Whether a device's `maxd` keeps noted resets, and lets the agents that
 * wait at a Claude limit go on once it's refilled.
 */
export const knowsClaudeResets = (view: ViewState, device: DeviceId): boolean =>
	(linkForDevice(view, device)?.protocol ?? 0) >= CLAUDE_RESETS_SINCE;

/** The account's note on its device, unless it has expired. */
export const resetNoteOf = (
	view: ViewState,
	device: DeviceId,
	account: AccountId,
	now: Timestamp
): ResetNote | null =>
	view.tables.device_settings
		.get(device)
		?.reset_notes?.find(
			(note) =>
				note.account === account &&
				note.count > 0 &&
				(note.expires_at == null || note.expires_at > now)
		) ?? null;

const same = (a: ResetNote, b: ResetNote): boolean =>
	a.account === b.account &&
	a.count === b.count &&
	(a.expires_at ?? null) === (b.expires_at ?? null) &&
	(a.refilled_at ?? null) === (b.refilled_at ?? null);

/** Whether two devices' notes say the same. */
export const sameResetNotes = (a: readonly ResetNote[], b: readonly ResetNote[]): boolean =>
	a.length === b.length && a.every((note, i) => same(note, b[i]!));
