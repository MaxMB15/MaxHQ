// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What the send button does on this phone while an agent works, Queue or
// Steer. It stays in a file in the app's documents, as the dispatcher's
// settings do.

import { type BusySend, busySendOf } from "@maxhq/shared/composer/send";
import { keptPref } from "@maxhq/shared/lib/kept-pref";

import { documentStorage } from "../../platform/storage";

const pref = keptPref<{ readonly pick: BusySend }>({
	storage: documentStorage("busy-send.txt"),
	read: (text) => ({ pick: busySendOf(text?.trim() ?? null) }),
	write: ({ pick }) => pick,
	what: () => "what the send button does",
});

/** This phone's pick. */
export const busySendPref = pref.store;

/** Keeps the pick. */
export const keepBusySend = (pick: BusySend) => pref.set({ pick });
