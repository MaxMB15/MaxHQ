// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// How long the phones' books keep an address a device's network access
// stopped listing, and how many. A phone hears of a new book only over a
// connection, so a book that dropped, say, the tailnet address while
// Tailscale was off could leave a phone away from home no way back. The
// Mac that writes the books reads these from the device's settings, which
// sit on its Network access card. Off keeps only the addresses the device
// lists now. A `maxd` from before the setting doesn't report it, and the
// books keep 30 days and 8 addresses.

import {
	DEFAULT_REMEMBER_DAYS,
	DEFAULT_REMEMBERED_ADDRESSES,
	type DeviceId,
	REMEMBER_DAYS_MAX,
	REMEMBERED_ADDRESSES_MAX,
	type RememberedAddresses,
} from "../bindings";
import { t } from "../i18n";
import type { Option } from "../new-agent/spec";
import { plural } from "../status/format";
import type { ViewState } from "../view/replica";

/** The setting with every value filled in. */
export type Remembered = { readonly days: number; readonly count: number };

/** What the books keep unless a device says otherwise: 30 days, 8 addresses. */
export const DEFAULT_REMEMBERED: Remembered = {
	days: DEFAULT_REMEMBER_DAYS,
	count: DEFAULT_REMEMBERED_ADDRESSES,
};

/** The longest a book keeps an address, in days: a year. */
export const MAX_REMEMBER_DAYS: number = REMEMBER_DAYS_MAX;

/** The most addresses a book keeps for a device. */
export const MAX_REMEMBERED: number = REMEMBERED_ADDRESSES_MAX;

/** The days Settings offers, with 0 for off, last. */
export const REMEMBER_DAYS = [7, 30, 90, 365, 0] as const;

/** The counts Settings offers. */
export const REMEMBERED_COUNTS = [2, 4, 8, 16] as const;

/** A device's setting as it reports it, with the defaults filled in. */
export const filledRemembered = (kept: RememberedAddresses | undefined): Remembered => ({
	days: kept?.days ?? DEFAULT_REMEMBERED.days,
	count: kept?.count ?? DEFAULT_REMEMBERED.count,
});

/** Whether two settings say the same. */
export const sameRemembered = (a: Remembered, b: Remembered): boolean =>
	a.days === b.days && a.count === b.count;

/** Whether the setting is the default, so Reset to default has nothing to do. */
export const rememberedIsDefault = (remembered: Remembered): boolean =>
	sameRemembered(remembered, DEFAULT_REMEMBERED);

/** Whether a device's `maxd` keeps the setting. */
export const keepsRemembered = (view: ViewState, device: DeviceId): boolean =>
	view.tables.device_settings.get(device)?.remembered_addresses !== undefined;

/** Days typed after Custom…, kept within what a device keeps. */
export const daysInRange = (days: number): number =>
	Math.min(MAX_REMEMBER_DAYS, Math.max(0, Math.round(days)));

/** A count typed after Custom…, kept within what a device keeps. */
export const countInRange = (count: number): number =>
	Math.min(MAX_REMEMBERED, Math.max(1, Math.round(count)));

/** The days in words, such as "30 days", or "Off" for 0. */
export const rememberDaysText = (days: number): string =>
	days === 0 ? t("Off") : plural(days, "day");

/** The count in words, such as "8 addresses". */
export const rememberedCountText = (count: number): string => plural(count, "address", "addresses");

/**
 * The options from `offered` with `current` among them, so a value set
 * elsewhere still shows, in `offered`'s order with 0 kept last.
 */
const withCurrent = (
	offered: readonly number[],
	current: number,
	text: (value: number) => string
): Option[] => {
	const rank = (value: number) => (value === 0 ? Infinity : value);
	return (offered.includes(current) ? [...offered] : [...offered, current])
		.sort((a, b) => rank(a) - rank(b))
		.map((value) => ({ value: String(value), label: text(value) }));
};

/** The days to pick from, Off last. */
export const rememberDaysOptions = (current: number): Option[] =>
	withCurrent(REMEMBER_DAYS, current, rememberDaysText);

/** The counts to pick from. */
export const rememberedCountOptions = (current: number): Option[] =>
	withCurrent(REMEMBERED_COUNTS, current, rememberedCountText);

/** The card's words, for the settings pages, their search and the guide. */
export const REMEMBERED_WORDS = {
	get group() {
		return t("Remembered addresses");
	},
	get hint() {
		return t("30 days, up to 8, by default");
	},
	get keepFor() {
		return t("Keep old addresses for");
	},
	keepForHint(name: string) {
		return t(
			"Phones keep an address {{name}} stopped listing for a while, so a phone away from home still has a way back once the address works again. Off keeps only the addresses it lists now.",
			{ name }
		);
	},
	get keepAtMost() {
		return t("Keep at most");
	},
	keepAtMostHint(name: string) {
		return t(
			"Phones try the addresses {{name}} lists now first, then these, the latest first. Each one that doesn't answer adds a moment to connecting.",
			{ name }
		);
	},
	get reset() {
		return t("Reset to default");
	},
};
