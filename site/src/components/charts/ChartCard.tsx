// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { useId, useState, type ReactNode } from "react";
import type { Chart } from "../../lib/chart";
import { useI18n } from "../../lib/i18n";
import { Empty } from "../Empty";
import { TableScroll } from "../TableScroll";
import { BarPlot, LinePlot } from "./Plot";

export const Legend = ({ chart }: { chart: Chart }) => (
	<ul className="legend">
		{chart.series.map((s) => (
			<li key={s.key} style={{ display: "flex", alignItems: "center" }}>
				<span className="sw" style={{ background: s.color }} />
				{s.label}
			</li>
		))}
	</ul>
);

/** The chart's numbers as a table: the way to read them without the plot, and the view with no script. */
export const DataTable = ({ chart, caption }: { chart: Chart; caption: string }) => {
	const { t } = useI18n();
	const withTotal = chart.series.length > 1 && chart.data.some((d) => d.total !== undefined);
	const notes = chart.noteLabels ?? [];
	return (
		<table className="tb">
			<caption className="sr-only">{caption}</caption>
			<thead>
				<tr>
					<th scope="col">{chart.category}</th>
					{chart.series.map((s) => (
						<th key={s.key} scope="col" className="num">
							{s.label}
						</th>
					))}
					{withTotal ? (
						<th scope="col" className="num">
							{t("Total")}
						</th>
					) : null}
					{notes.map((label) => (
						<th key={label} scope="col" className="num">
							{label}
						</th>
					))}
				</tr>
			</thead>
			<tbody>
				{/* Newest first, the order a reader looks for. */}
				{[...chart.data].reverse().map((d) => (
					<tr key={d.title}>
						<th scope="row">{d.title}</th>
						{d.cells.map((cell, k) => (
							<td key={k} className="num">
								{cell}
							</td>
						))}
						{withTotal ? <td className="num">{d.total ?? "—"}</td> : null}
						{notes.map((label) => (
							<td key={label} className="num">
								{d.notes?.find((n) => n.label === label)?.value ?? "—"}
							</td>
						))}
					</tr>
				))}
			</tbody>
		</table>
	);
};

/**
 * A card with a heading, a chart and a button that swaps it for a table. With
 * no data it shows the empty state instead, never a made-up chart.
 */
export const ChartCard = ({
	title,
	note,
	chart,
	empty,
	height,
	controls,
}: {
	title: string;
	note?: string;
	chart: Chart | null;
	empty: { title: string; note?: string };
	height: number;
	/** More buttons beside the table toggle, such as a range. */
	controls?: ReactNode;
}) => {
	const { t } = useI18n();
	const id = useId();
	const [table, setTable] = useState(false);
	return (
		<section
			className="card card-16"
			aria-labelledby={`${id}-title`}
			style={{ padding: 22, display: "flex", flexDirection: "column", gap: 12, minWidth: 0 }}
		>
			<div
				style={{ display: "flex", alignItems: "center", gap: "8px 12px", flexWrap: "wrap" }}
			>
				<div
					style={{
						display: "flex",
						flexDirection: "column",
						gap: 2,
						flex: "1 1 200px",
						minWidth: 0,
					}}
				>
					<h2
						id={`${id}-title`}
						className="h"
						style={{ fontSize: 20, fontStretch: "108%" }}
					>
						{title}
					</h2>
					{note ? <span className="small">{note}</span> : null}
				</div>
				{controls}
				{chart ? (
					<button
						type="button"
						className="toggle"
						data-toggle
						onClick={() => setTable((v) => !v)}
					>
						{table ? t("Show chart") : t("Show table")}
					</button>
				) : null}
			</div>
			{chart ? (
				<>
					<Legend chart={chart} />
					<div hidden={table} data-chart-plot>
						{chart.kind === "bars" ? (
							<BarPlot chart={chart} height={height} label={title} />
						) : (
							<LinePlot chart={chart} height={height} label={title} />
						)}
					</div>
					<TableScroll label={title} hidden={!table} data-chart-table>
						<DataTable chart={chart} caption={title} />
					</TableScroll>
				</>
			) : (
				<Empty title={empty.title} note={empty.note} />
			)}
		</section>
	);
};
