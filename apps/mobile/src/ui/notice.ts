// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A short word after something happened, in place of an alert you had to
// tap away: a toast for what went well ("Copied", "Saved as Markdown") that
// goes by itself, and a banner for what failed, which stays until you close
// it so you can read why without anything blocking the screen. A failure's
// first sentence heads the banner and the rest goes under it. `notify` and
// `notifyError` ask here and Notices, mounted once in the app, draws it. A
// new notice takes the place of the one showing. This file stays free of
// React Native so its rules can be tested on their own.

import { createStore } from "zustand/vanilla";

/** A toast for what went well, or a banner for what failed. */
export type NoticeTone = "done" | "error";

export type Notice = {
	readonly id: number;
	readonly text: string;
	/** A second line, such as why it failed. */
	readonly detail?: string;
	readonly tone: NoticeTone;
};

/** How long a toast stays. A banner stays until it's closed. */
export const TOAST_MS = 2_500;

/** The notice showing, or null. */
export const notices = createStore<{ readonly notice: Notice | null }>(() => ({ notice: null }));

let given = 0;

/** Shows `text` as a toast, or as a banner when `tone` is "error". */
export const notify = (
	text: string,
	options: { readonly detail?: string; readonly tone?: NoticeTone } = {}
): void => {
	given += 1;
	notices.setState({
		notice: {
			id: given,
			text,
			...(options.detail ? { detail: options.detail } : {}),
			tone: options.tone ?? "done",
		},
	});
};

/**
 * A failure as the banner shows it: its first sentence, without the full
 * stop, in bold, and the rest under it, as in "Couldn't change the model"
 * over "devbox didn't answer." A failure of one sentence has no second line.
 */
export const failureParts = (text: string): { readonly text: string; readonly detail?: string } => {
	const end = /[.!?](\s+)/.exec(text);
	if (!end) return { text: text.replace(/\.$/, "") };
	const rest = text.slice(end.index + end[0].length).trim();
	const head = text.slice(0, end.index + (end[0][0] === "." ? 0 : 1));
	return rest ? { text: head, detail: rest } : { text: head };
};

/**
 * Shows a banner that something failed: `text`, without a full stop, and
 * `why` under it, or, given only `text`, its first sentence over the rest
 * (`failureParts`).
 */
export const notifyError = (text: string, why?: string): void => {
	const parts =
		why === undefined ? failureParts(text) : { text: text.replace(/\.$/, ""), detail: why };
	notify(parts.text, { detail: parts.detail, tone: "error" });
};

/** Takes the notice `id` away, unless a newer one has taken its place. */
export const unnotify = (id: number): void => {
	if (notices.getState().notice?.id === id) notices.setState({ notice: null });
};

/** What a screen reader says for `notice`: its line, then its detail as a sentence of its own. */
export const spoken = (notice: Pick<Notice, "text" | "detail">): string => {
	if (!notice.detail) return notice.text;
	const stop = /[.!?…]$/.test(notice.text) ? "" : ".";
	return `${notice.text}${stop} ${notice.detail}`;
};
