// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What the phone calls the computers it pairs with. Its text was written
// for a Mac, and a paired PC or Linux machine reads it in the desktop's
// words for that system, through the same i18next contexts: "the Mac"
// reads "the PC" for Windows and "the computer" for Linux. Before the first
// pairing, and while the paired computers' systems aren't known yet, the
// iPhone keeps "Mac" as it always has and Android says "computer". Paired
// computers of different systems read as "computer" too. It imports no
// React Native, so the tests and plain modules use it.

import { t } from "@maxhq/shared/i18n";
import { type OsWording, wordingFor } from "@maxhq/shared/lib/os";
import type { ViewState } from "@maxhq/shared/view/replica";

import type { PairedMac } from "../../data/native-source";
import { OS, type PhoneOs } from "../../platform/os";

/** The context the paired computers' text takes: none for a Mac. */
export type ComputerWording = OsWording | undefined;

/** The words before any computer's system is known. */
export const unknownWording = (os: PhoneOs): ComputerWording =>
	os === "ios" ? undefined : "linux";

/**
 * The system a paired computer runs, from its own device in the view. The
 * phone's core names a computer after its device, which its book lists
 * with the rest, so the device of that name is the computer. Undefined
 * until the view knows that device.
 */
export const computerOs = (view: ViewState, mac: PairedMac): string | undefined => {
	const own = mac.devices.find((device) => device.name === mac.name);
	return own ? view.tables.device.get(own.device)?.os : undefined;
};

/** The words for `macs`, the paired computers, on a phone running `os`. */
export const computerWording = (
	view: ViewState,
	macs: readonly PairedMac[],
	os: PhoneOs
): ComputerWording => {
	const words = new Set<ComputerWording>();
	for (const mac of macs) {
		if (mac.by_hand) continue;
		const system = computerOs(view, mac);
		if (system) words.add(wordingFor(system));
	}
	if (words.size === 0) return unknownWording(os);
	return words.size === 1 ? [...words][0] : "linux";
};

let current: ComputerWording = unknownWording(OS);

/** Sets the words the paired computers take, as the root does when they change. */
export const setComputerWording = (wording: ComputerWording): void => {
	current = wording;
};

/** The words the paired computers take now. */
export const computerWordingNow = (): ComputerWording => current;

/**
 * `t` for text that names the paired computer: its `_windows` or `_linux`
 * form for a PC or a Linux machine, its own words for a Mac.
 */
export const tc = (key: string, options?: Parameters<typeof t>[1]): string =>
	t(key, { ...options, context: current });

/** A Mac text's own phone forms, for a paired PC and a Linux computer. */
export type PhoneForms = { readonly windows: string; readonly linux: string };

/**
 * `tc` for text whose desktop `_windows` and `_linux` forms say "this PC"
 * or "this computer", the computer the desktop runs on. Both apps share
 * one set of keys, so the phone's forms for the paired computer, "the PC"
 * or "the computer", have keys of their own.
 */
export const tcOwn = (mac: string, forms: PhoneForms, options?: Parameters<typeof t>[1]): string =>
	t(current === undefined ? mac : current === "windows" ? forms.windows : forms.linux, {
		...options,
		context: undefined,
	});

/** "On the Mac", for where a setting lives on the paired computer. */
export const onTheComputer = (): string =>
	tcOwn("On the Mac", { windows: "On the PC", linux: "On the computer" });
