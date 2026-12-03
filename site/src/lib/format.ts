// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import type { Locale } from "./routes";

/**
 * Numbers, dates and sizes in the page's language. The build formats them in
 * Node and the page only shows the text, so the browser's own Intl data can't
 * make the hydrated page differ from the prerendered one.
 */
export type Format = ReturnType<typeof formatFor>;

export const formatFor = (locale: Locale) => {
	const whole = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
	const oneDecimal = new Intl.NumberFormat(locale, {
		minimumFractionDigits: 1,
		maximumFractionDigits: 1,
	});
	const signed = new Intl.NumberFormat(locale, {
		maximumFractionDigits: 1,
		signDisplay: "exceptZero",
	});
	const percent = new Intl.NumberFormat(locale, {
		style: "percent",
		minimumFractionDigits: 1,
		maximumFractionDigits: 1,
	});
	const wholePercent = new Intl.NumberFormat(locale, {
		style: "percent",
		maximumFractionDigits: 0,
	});
	const compact = new Intl.NumberFormat(locale, {
		notation: "compact",
		maximumFractionDigits: 0,
	});
	// German's short form has no word for thousands, so Intl writes 10.404
	// where English writes 10K. "Tsd." is the usual abbreviation.
	const thousands = (n: number) =>
		locale === "de" && Math.abs(n) >= 1000 && Math.abs(n) < 1_000_000
			? `${whole.format(Math.round(n / 1000))}\u00a0Tsd.`
			: null;
	const longDate = new Intl.DateTimeFormat(locale, { dateStyle: "long", timeZone: "UTC" });
	const shortDate = new Intl.DateTimeFormat(locale, {
		month: "short",
		day: "numeric",
		timeZone: "UTC",
	});
	const megabytes = (digits: number) =>
		new Intl.NumberFormat(locale, {
			style: "unit",
			unit: "megabyte",
			maximumFractionDigits: digits,
		});
	return {
		number: (n: number) => whole.format(n),
		decimal: (n: number) => oneDecimal.format(n),
		/** A change with its sign, such as +181 or −0.4. */
		signed: (n: number) => signed.format(n),
		/** A share given as 0–100, such as 66.0 %. */
		percent: (n: number) => percent.format(n / 100),
		/** An axis label for a share given as 0–100, such as 40 %. */
		wholePercent: (n: number) => wholePercent.format(n / 100),
		compact: (n: number) => thousands(n) ?? compact.format(n),
		/** A count rounded down to the hundred, for a figure that keeps growing. */
		atLeast: (n: number) => whole.format(Math.floor(n / 100) * 100),
		date: (iso: string) => longDate.format(new Date(iso)),
		shortDate: (iso: string) => shortDate.format(new Date(iso)),
		/** A file size in megabytes, as GitHub counts them. */
		size: (bytes: number) => {
			const mb = bytes / 1_000_000;
			return megabytes(mb >= 10 ? 0 : 1).format(mb);
		},
	};
};
