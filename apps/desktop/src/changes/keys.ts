// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// How the button of a form that ⌘Return sends writes its key.

import { keyHint } from "@/layout/shortcuts";
import { onMac } from "@/native/platform";

/** Command and Return, as ⌘↩ or Ctrl+Enter. */
export const commandReturnHint = (): string =>
	keyHint({ label: onMac() ? "↩" : "Enter", code: "Enter" });
