// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The replies and reviews you're writing. A text stays until it's sent, so
// looking at another tab, PR or agent in between loses nothing. Quitting
// MaxHQ does.

import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";

import type { PullKey } from "../bindings";
import { keyHost } from "../forge/forges";

/** What a PR's texts, and its comments on lines, are kept under. */
export const notesKey = (key: PullKey): string =>
	`${keyHost(key)}/${key.repo.toLowerCase()}#${key.number}`;

/** What the reply in a thread of a PR is kept under. */
export const replyKey = (key: PullKey, thread: string): string => `${notesKey(key)}/${thread}`;

const texts = createStore<Readonly<Record<string, string>>>()(() => ({}));

/** The text kept under `key`, and a setter for it. */
export const useWritten = (key: string): readonly [string, (text: string) => void] => [
	useStore(texts, (all) => all[key] ?? ""),
	(text) => texts.setState({ [key]: text }),
];
