// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// When Claude Code and Codex agents compact their conversation: at a token
// count each device sets per vendor, 200k until you pick another, which an
// agent's own choice overrides. Zero leaves it to the model. A `maxd` from
// before this setting doesn't report it, and leaves it to the model.

import type { DeviceId } from "../bindings";
import type { ViewState } from "../view/replica";

/** Where agents compact until you pick otherwise, in tokens. */
export const DEFAULT_COMPACT_AT = 200_000;

/** The lowest point an agent compacts at, in tokens. */
export const COMPACT_AT_MIN = 100_000;

/** Whether a device's `maxd` has the setting, as its settings show. */
export const knowsCompactAt = (view: ViewState, device: DeviceId): boolean =>
	view.tables.device_settings.get(device)?.claude_compact_at !== undefined;
