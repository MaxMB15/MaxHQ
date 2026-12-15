// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { COLORS } from "../../lib/chart";
import {
	LANGUAGE_NAMES,
	PACKAGE_SORT_FIRST,
	sortPackages,
	type PackageRow,
	type PackageSortKey,
} from "../../lib/coverage";
import { useI18n } from "../../lib/i18n";
import { assetPath } from "../../lib/routes";
import { Empty } from "../Empty";
import { TableScroll } from "../TableScroll";
import { Card, CardTitle, Dash, Meter, SortHeader, useSort } from "./parts";

const SPARK_W = 84;
const SPARK_H = 24;

/**
 * A package's line coverage over its last runs, as a small line. It frames at
 * least ten points, so a tenth of a point doesn't look like a cliff.
 */
export const Sparkline = ({ values, color }: { values: (number | null)[]; color: string }) => {
	const known = values.filter((v): v is number => v !== null);
	if (known.length < 2) return null;
	const low = Math.min(...known);
	const high = Math.max(...known);
	const span = Math.max(10, high - low);
	const min = Math.max(0, Math.min(low - (span - (high - low)) / 2, 100 - span));
	const x = (i: number) => 2 + (i / Math.max(1, values.length - 1)) * (SPARK_W - 4);
	const y = (v: number) => SPARK_H - 3 - ((v - min) / span) * (SPARK_H - 6);
	// A run without the package breaks the line.
	const runs: string[][] = [[]];
	values.forEach((v, i) => {
		if (v === null) runs.push([]);
		else runs.at(-1)!.push(`${x(i).toFixed(1)},${y(v).toFixed(1)}`);
	});
	const last = values.length - 1;
	const end = values[last];
	return (
		<svg
			width={SPARK_W}
			height={SPARK_H}
			viewBox={`0 0 ${SPARK_W} ${SPARK_H}`}
			aria-hidden="true"
			style={{ display: "block", overflow: "visible" }}
		>
			{runs
				.filter((run) => run.length > 1)
				.map((run, i) => (
					<polyline
						key={i}
						points={run.join(" ")}
						fill="none"
						stroke={color}
						strokeWidth={1.5}
						strokeLinejoin="round"
						strokeLinecap="round"
					/>
				))}
			{end !== null && end !== undefined ? (
				<circle cx={x(last)} cy={y(end)} r={2.5} fill={color} />
			) : null}
		</svg>
	);
};

/** Every package's coverage, sortable by any number, lowest line coverage first. */
export const PackageTable = ({ rows }: { rows: PackageRow[] }) => {
	const { t } = useI18n();
	const [sort, onSort] = useSort<PackageSortKey>(
		{ key: "share", dir: "asc" },
		PACKAGE_SORT_FIRST
	);
	const sorted = sortPackages(rows, sort);
	const title = t("Coverage by package");
	// Records from before functions and branches were kept have neither, so
	// their columns stay out rather than fill with dashes.
	const withFunctions = rows.some((p) => p.functions);
	const withBranches = rows.some((p) => p.branches);
	const header = (column: PackageSortKey, label: string, num = true) => (
		<SortHeader column={column} sort={sort} onSort={onSort} num={num}>
			{label}
		</SortHeader>
	);
	return (
		<Card label="cov-packages">
			<CardTitle
				id="cov-packages"
				note={
					!rows.length
						? undefined
						: withBranches
							? t(
									"Branches for TypeScript, regions for Rust. Change is since the run before."
								)
							: t("Change is since the run before.")
				}
			>
				{title}
			</CardTitle>
			{rows.length ? (
				<TableScroll label={title}>
					<table className="tb cov-tb">
						<caption className="sr-only">{title}</caption>
						<thead>
							<tr>
								{header("name", t("Package"), false)}
								{header("share", t("Covered"), false)}
								{header("lines", t("Lines"))}
								{withFunctions ? header("functions", t("Functions")) : null}
								{withBranches ? header("branches", t("Branches / regions")) : null}
								{header("change", t("Change"))}
								<th scope="col">{t("History")}</th>
								<th scope="col">{t("Report")}</th>
							</tr>
						</thead>
						<tbody>
							{sorted.map((p) => {
								const color = COLORS[p.language];
								return (
									<tr key={p.name}>
										<th scope="row" style={{ fontWeight: 400 }}>
											<span
												className="sw"
												style={{ background: color }}
												aria-hidden="true"
											/>
											<span className="mono" style={{ fontSize: 13.5 }}>
												{p.name}
											</span>
											<span className="sr-only">
												{" "}
												({LANGUAGE_NAMES[p.language]})
											</span>
										</th>
										<td style={{ minWidth: 160 }}>
											<Meter share={p.share} color={color} />
										</td>
										<td className="num small">{p.lines}</td>
										{withFunctions ? (
											<td className="num">
												{p.functions ? (
													p.functions.text
												) : (
													<Dash label={t("not measured yet")} />
												)}
											</td>
										) : null}
										{withBranches ? (
											<td className="num">
												{p.branches ? (
													p.branches.text
												) : (
													<Dash label={t("not measured yet")} />
												)}
											</td>
										) : null}
										<td className="num">
											{p.change ? (
												p.change.text
											) : (
												<Dash label={t("no earlier run")} />
											)}
										</td>
										<td>
											<Sparkline values={p.spark} color={color} />
											{p.sparkText ? (
												<span className="sr-only">{p.sparkText}</span>
											) : null}
										</td>
										<td>
											{p.report ? (
												<a
													href={assetPath(p.report)}
													className="cov-link"
													aria-label={t(
														"Coverage report for {{package}}",
														{ package: p.name }
													)}
												>
													{t("Open")}
												</a>
											) : (
												<span className="small">—</span>
											)}
										</td>
									</tr>
								);
							})}
						</tbody>
					</table>
				</TableScroll>
			) : (
				<Empty
					title={t("Not measured yet")}
					note={t("Coverage is measured on each merge to main.")}
				/>
			)}
		</Card>
	);
};
