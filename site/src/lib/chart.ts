// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

/** One series in a chart. Its colour follows the thing it counts on every chart. */
export type Series = { key: string; label: string; color: string };

export type Tick = { value: number; label: string };

/** One bar, or one point on a line: a category with a value per series. */
export type Datum = {
	/** The short label under the axis, such as a version. */
	label: string;
	/** The tooltip's heading, and the table's first cell. */
	title: string;
	/** Per series, in the chart's series order. Null where nothing was measured. */
	values: (number | null)[];
	/** The same values as the page shows them. */
	cells: string[];
	/** The bar's total, for stacked bars. */
	total?: string;
	/** Extra lines for the tooltip and table, such as counts that aren't stacked. */
	notes?: { label: string; value: string }[];
};

export type Chart = {
	kind: "bars" | "line";
	/** The table's heading for the category column. */
	category: string;
	series: Series[];
	data: Datum[];
	min: number;
	max: number;
	ticks: Tick[];
	/** The headings for `notes`, when the data has them. */
	noteLabels?: string[];
};

/** The colours validated against the card surface. */
export const COLORS = {
	typescript: "#338ced",
	rust: "#e76624",
	other: "#00a888",
	macos: "#338ced",
	windows: "#00a888",
	linux: "#e76624",
	android: "#b8109c",
} as const;

const niceStep = (raw: number): number => {
	const power = 10 ** Math.floor(Math.log10(raw));
	const fraction = raw / power;
	return (fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10) * power;
};

/** An axis from zero for counts, with four or five whole-number steps. */
export const countAxis = (
	max: number,
	label: (n: number) => string
): { min: number; max: number; ticks: Tick[] } => {
	const step = Math.max(1, niceStep(Math.max(max, 1) / 4));
	const top = Math.max(step, Math.ceil(max / step) * step);
	const ticks: Tick[] = [];
	for (let v = 0; v <= top; v += step) ticks.push({ value: v, label: label(v) });
	return { min: 0, max: top, ticks };
};

/**
 * An axis for percentages that frames the values in steps of ten, so a few
 * points of change still show on a line.
 */
export const percentAxis = (
	values: number[],
	label: (n: number) => string
): { min: number; max: number; ticks: Tick[] } => {
	const low = Math.min(...values);
	const high = Math.max(...values);
	let min = Math.max(0, Math.floor((low - 2) / 10) * 10);
	let max = Math.min(100, Math.ceil((high + 2) / 10) * 10);
	if (max - min < 20) {
		if (max + 10 <= 100) max += 10;
		else min = Math.max(0, min - 10);
	}
	const step = max - min > 60 ? 20 : 10;
	const ticks: Tick[] = [];
	for (let v = min; v <= max; v += step) ticks.push({ value: v, label: label(v) });
	return { min, max, ticks };
};
