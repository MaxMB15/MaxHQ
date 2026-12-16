// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What the command palette asks of an agent's header, which holds the name
// field and the Move dialog.

import { createAsks } from "./asks";

/** The header turns the title into a field, or opens the Move dialog. */
export type HeaderAsk = "rename" | "move";

export const headerAsks = createAsks<HeaderAsk>();
