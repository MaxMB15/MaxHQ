// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What the list of an agent's actions asks of its header, which holds the
// name field, the Move dialog, the access sheet and the field that links a
// pull request.

import { createAsks } from "./asks";

/** The header turns the title into a field, or opens one of its dialogs. */
export type HeaderAsk = "rename" | "move" | "access" | "link";

export const headerAsks = createAsks<HeaderAsk>();
