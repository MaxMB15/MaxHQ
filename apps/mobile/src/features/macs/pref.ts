// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// How this phone shows several Macs, and the Mac it shows one at a time.
// It stays in a file in the app's documents, as the dispatcher's settings
// do.

import { keptPref } from "@maxhq/shared/lib/kept-pref";

import { documentStorage } from "../../platform/storage";
import { type MacsPref, macsPrefOf } from "./macs";

const pref = keptPref<MacsPref>({
	storage: documentStorage("macs.json"),
	read: macsPrefOf,
	write: JSON.stringify,
	what: () => "how the Macs show",
});

/** This phone's choice. */
export const macsPref = pref.store;

/** Keeps a change to the choice. */
export const keepMacsPref = pref.set;
