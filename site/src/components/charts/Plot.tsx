// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { useRef, useState, type KeyboardEvent } from "react";
import type { Chart, Datum } from "../../lib/chart";
import { useI18n } from "../../lib/i18n";

/** At most this many labels under the axis, so they never run into each other. */
const MAX_LABELS = 8;

const share = (chart: Chart, value: number) =>
	chart.max === chart.min ? 0 : ((value - chart.min) / (chart.max - chart.min)) * 100;

/** Where a bar or point sits across the plot, as a percentage: the middle of its slot. */
const across = (i: number, n: number) => ((i + 0.5) / n) * 100;

/**
 * One tab stop for the whole chart; the arrow keys, Home and End move between
 * the bars or points, and each shows its tooltip while it has focus.
 */
const useRoving = (count: number) => {
	const [active, setActive] = useState(0);
	const refs = useRef<(HTMLElement | null)[]>([]);
	const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
		const next =
			event.key === "ArrowRight"
				? Math.min(count - 1, active + 1)
				: event.key === "ArrowLeft"
					? Math.max(0, active - 1)
					: event.key === "Home"
						? 0
						: event.key === "End"
							? count - 1
							: null;
		if (next === null) return;
		event.preventDefault();
		setActive(next);
		refs.current[next]?.focus();
	};
	const item = (i: number) => ({
		ref: (el: HTMLElement | null) => {
			refs.current[i] = el;
		},
		tabIndex: i === active ? 0 : -1,
		onKeyDown,
		onFocus: () => setActive(i),
	});
	return item;
};

/** What a screen reader hears for one bar or point: the same as its tooltip. */
const describe = (chart: Chart, d: Datum, totalLabel: string) =>
	[
		d.title,
		...chart.series.map((s, i) => `${s.label} ${d.cells[i] ?? "—"}`),
		...(d.total !== undefined ? [`${totalLabel} ${d.total}`] : []),
		...(d.notes ?? []).map((n) => `${n.label} ${n.value}`),
	].join(", ");

const Tip = ({ chart, d, i }: { chart: Chart; d: Datum; i: number }) => {
	const { t } = useI18n();
	const n = chart.data.length;
	const edge = n > 1 && i < n * 0.25 ? " at-start" : n > 1 && i >= n * 0.75 ? " at-end" : "";
	return (
		<div className={`tip${edge}`} aria-hidden="true">
			<div style={{ fontWeight: 650, color: "#f3f6fa", marginBottom: 2 }}>{d.title}</div>
			{chart.series.map((s, k) => (
				<div key={s.key} className="tip-row">
					<span className="sw" style={{ background: s.color, margin: 0 }} />
					<span style={{ color: "#c9d0da" }}>{s.label}</span>
					<span className="v">{d.cells[k] ?? "—"}</span>
				</div>
			))}
			{d.total !== undefined && chart.series.length > 1 ? (
				<div
					className="tip-row"
					style={{ borderTop: "1px solid #2c333e", marginTop: 4, paddingTop: 4 }}
				>
					<span style={{ color: "#c9d0da" }}>{t("Total")}</span>
					<span className="v">{d.total}</span>
				</div>
			) : null}
			{(d.notes ?? []).map((note) => (
				<div key={note.label} className="tip-row" style={{ color: "#8b94a3" }}>
					<span>{note.label}</span>
					<span className="v">{note.value}</span>
				</div>
			))}
		</div>
	);
};

/** Horizontal lines at each tick, with the tick's value to the left. Kept faint so the data leads. */
const Grid = ({ chart }: { chart: Chart }) => (
	<>
		{chart.ticks.map((tick) => (
			<div
				key={tick.value}
				className="gl"
				style={{ top: `${100 - share(chart, tick.value)}%` }}
			>
				<span>{tick.label}</span>
			</div>
		))}
	</>
);

/** The categories under the plot, thinned to a readable few, keeping the newest. */
const XLabels = ({ chart }: { chart: Chart }) => {
	const n = chart.data.length;
	const step = Math.ceil(n / MAX_LABELS);
	const phoneStep = Math.ceil(n / 4);
	return (
		<div className="xl" aria-hidden="true">
			{chart.data.map((d, i) => {
				const back = n - 1 - i;
				if (back % step !== 0) return null;
				return (
					<span
						key={i}
						className={back % phoneStep === 0 ? undefined : "minor"}
						style={{ left: `${across(i, n)}%` }}
					>
						{d.label}
					</span>
				);
			})}
		</div>
	);
};

/** Stacked bars, one per category, the first series at the bottom. */
export const BarPlot = ({
	chart,
	height,
	label,
}: {
	chart: Chart;
	height: number;
	label: string;
}) => {
	const { t } = useI18n();
	const item = useRoving(chart.data.length);
	return (
		<div>
			<div className="plot" style={{ height }} role="group" aria-label={label}>
				<Grid chart={chart} />
				<div className="bars">
					{chart.data.map((d, i) => (
						<div
							key={i}
							className="slot"
							role="img"
							aria-label={describe(chart, d, t("Total"))}
							{...item(i)}
						>
							<div className="bar">
								{d.values.map((v, k) =>
									v ? (
										<div
											key={chart.series[k]?.key ?? k}
											className="seg"
											style={{
												height: `${(share(chart, v) / 100) * height}px`,
												background: chart.series[k]?.color,
											}}
										/>
									) : null
								)}
							</div>
							<Tip chart={chart} d={d} i={i} />
						</div>
					))}
				</div>
			</div>
			<XLabels chart={chart} />
		</div>
	);
};

/**
 * Lines through each category, one per series. A gap in the data breaks the
 * line rather than bridging it, and a lone point shows as a dot.
 */
export const LinePlot = ({
	chart,
	height,
	label,
}: {
	chart: Chart;
	height: number;
	label: string;
}) => {
	const { t } = useI18n();
	const item = useRoving(chart.data.length);
	const n = chart.data.length;
	const y = (v: number) => 100 - share(chart, v);
	return (
		<div>
			<div className="plot" style={{ height }} role="group" aria-label={label}>
				<Grid chart={chart} />
				<svg
					viewBox="0 0 100 100"
					preserveAspectRatio="none"
					aria-hidden="true"
					style={{
						position: "absolute",
						inset: 0,
						width: "100%",
						height: "100%",
						overflow: "visible",
					}}
				>
					{chart.series.map((s, k) => {
						// Runs of measured points; a null ends one run and starts the next.
						const runs: string[][] = [[]];
						chart.data.forEach((d, i) => {
							const v = d.values[k];
							if (v === null || v === undefined) runs.push([]);
							else runs.at(-1)!.push(`${across(i, n)},${y(v)}`);
						});
						return runs
							.filter((run) => run.length > 1)
							.map((run, r) => (
								<polyline
									key={`${s.key}-${r}`}
									points={run.join(" ")}
									fill="none"
									stroke={s.color}
									strokeWidth={2}
									strokeLinejoin="round"
									strokeLinecap="round"
									vectorEffect="non-scaling-stroke"
								/>
							));
					})}
				</svg>
				{chart.data.map((d, i) =>
					chart.series.map((s, k) => {
						const v = d.values[k];
						return v === null || v === undefined ? null : (
							<span
								key={`${i}-${s.key}`}
								className="mk"
								style={{
									left: `${across(i, n)}%`,
									top: `${y(v)}%`,
									background: s.color,
								}}
							/>
						);
					})
				)}
				{chart.data.map((d, i) => (
					<div
						key={i}
						className="hit"
						role="img"
						aria-label={describe(chart, d, t("Total"))}
						style={{ left: `${(i / n) * 100}%`, width: `${100 / n}%` }}
						{...item(i)}
					>
						<span className="cross" />
						<Tip chart={chart} d={d} i={i} />
					</div>
				))}
			</div>
			<XLabels chart={chart} />
		</div>
	);
};
