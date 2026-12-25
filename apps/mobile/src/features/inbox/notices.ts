// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The inbox's notice, with its Undo, shared by every row's swipe and the
// strip that shows it, as each desktop window keeps one.

import { useStore } from "zustand";

import { type InboxNoticeState, noticesOf } from "@maxhq/shared/ui/inbox-notice";

import { useServices } from "../../services";

export { noticesOf };

/** Reads the notice and failures. */
export const useNotices = <T>(selector: (state: InboxNoticeState) => T): T =>
	useStore(noticesOf(useServices()).store, selector);
