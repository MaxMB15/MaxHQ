// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Copying inside a frame, where a file's viewer and a visual draw. A frame
// has a document of its own, so the window's copy never hears it, and its
// origin can't read the setting. The app tells each frame what the usual
// copy does, as it loads and whenever that changes, and the frame puts its
// selection's words on the clipboard alone when that's raw text.

import type { Form } from "./forms";

type CopyForm = { readonly type: "maxhq-frame:copy"; readonly form: Form };

const isCopyForm = (data: unknown): data is CopyForm =>
	typeof data === "object" &&
	data !== null &&
	(data as { type?: unknown }).type === "maxhq-frame:copy";

/** What the app sends a frame. */
export const copyForm = (form: Form): CopyForm => ({ type: "maxhq-frame:copy", form });

let form: Form = "raw";

const onMessage = (event: MessageEvent) => {
	if (event.source === window.parent && isCopyForm(event.data)) form = event.data.form;
};

// After the page's own handlers, so a copy it fills in stays its own.
const onCopy = (event: ClipboardEvent) => {
	const text = document.getSelection()?.toString() ?? "";
	if (form !== "raw" || event.defaultPrevented || !event.clipboardData || text === "") return;
	event.clipboardData.setData("text/plain", text);
	event.preventDefault();
};

/** In a frame, has its copies follow the setting. Again after its document is written anew. */
export const followCopyForm = (): void => {
	window.addEventListener("message", onMessage);
	window.addEventListener("copy", onCopy);
};
