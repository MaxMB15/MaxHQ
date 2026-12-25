// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The push token and the kinds you want, kept together so either change
// sends both. The kinds stay in a file in the app's documents; the token
// comes from iOS on each launch.

import type { PushKind } from "@maxhq/shared/bindings";
import { keptPref } from "@maxhq/shared/lib/kept-pref";
import { readKinds, writeKinds } from "@maxhq/shared/push/push";

import { documentStorage } from "../platform/storage";

export type PushState = {
	/** The device token iOS gave, once it has. */
	readonly token: string | null;
	readonly kinds: readonly PushKind[];
};

const pref = keptPref<PushState>({
	storage: documentStorage("push-kinds.json"),
	read: (text) => ({ token: null, kinds: readKinds(text) }),
	write: ({ kinds }) => writeKinds(kinds),
	what: () => "the kinds of notification you want",
});

export const pushStore = pref.store;

/** Keeps the kinds you picked and sends them with the token. */
export const keepKinds = (kinds: readonly PushKind[]) => pref.set({ kinds });
