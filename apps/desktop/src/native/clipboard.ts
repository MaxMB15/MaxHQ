// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Plain text to and from the clipboard, for copying, cutting and pasting as
// raw text. In the app it goes through the system's clipboard, since the
// webview hands the page the clipboard only inside a paste event and lets
// it write only from a click or a key in the page, which a native menu's
// pick isn't. A write there puts the text on alone, with every other type
// the clipboard held taken off. Outside the app the browser's clipboard
// stands in.

import { commands } from "@/data/tauri-commands";

import { unwrap } from "./failure";
import { inApp } from "./platform";

/** The plain text on the clipboard, or null when it holds none. */
export const readClipboardText = async (): Promise<string | null> => {
	if (inApp()) return unwrap(commands.readClipboardText());
	const text = await navigator.clipboard?.readText?.();
	return text ? text : null;
};

/** Puts `text` on the clipboard as plain text and nothing else. */
export const writeClipboardText = async (text: string): Promise<void> => {
	if (inApp()) {
		await unwrap(commands.writeClipboardText(text));
		return;
	}
	await navigator.clipboard.writeText(text);
};
