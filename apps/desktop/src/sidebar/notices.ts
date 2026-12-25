// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The window's inbox notices: the one the sidebar shows under its list, with
// its Undo, and the failures beside it. The menus, the shortcuts and the
// notice itself all reach the same one through `noticesOf`.

import { useStore } from "zustand";

import { useServices } from "@/app/services";
import { type InboxNoticeState, noticesOf } from "@maxhq/shared/ui/inbox-notice";

export { noticesOf };

/** Reads the window's notice and failures. */
export const useNotices = <T>(selector: (state: InboxNoticeState) => T): T =>
	useStore(noticesOf(useServices()).store, selector);
