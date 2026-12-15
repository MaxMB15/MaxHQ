// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import type { ReactNode } from "react";
import { ChartCard } from "../components/charts/ChartCard";
import { Empty } from "../components/Empty";
import { ArrowIcon } from "../components/icons";
import { QualityNav } from "../components/QualityNav";
import { TableScroll } from "../components/TableScroll";
import { COLORS } from "../lib/chart";
import { fit } from "../lib/fit";
import { useI18n, type Translate } from "../lib/i18n";
import type { CheckState, PackageRow, QualityModel, QualityTile } from "../lib/quality";
import { assetPath, pathOf } from "../lib/routes";

const LANGUAGE_NAMES = { typescript: "TypeScript", rust: "Rust" } as const;

/** A value the run didn't measure: a dash on screen, and words for a screen reader. */
export const NotMeasured = () => {
	const { t } = useI18n();
	return (
		<span style={{ color: "#7a8391" }}>
			<span aria-hidden="true">—</span>
			<span className="sr-only">{t("not measured yet")}</span>
		</span>
	);
};

const Card = ({ children, gap = 12 }: { children: ReactNode; gap?: number }) => (
	<section
		className="card"
		style={{ padding: 22, display: "flex", flexDirection: "column", gap, minWidth: 0 }}
	>
		{children}
	</section>
);

const CardTitle = ({ children, aside }: { children: string; aside?: ReactNode }) => (
	<div style={{ display: "flex", alignItems: "center", gap: "4px 10px", flexWrap: "wrap" }}>
		<h2 className="h" style={{ fontSize: 20, fontStretch: "108%" }}>
			{children}
		</h2>
		{aside}
	</div>
);

const Tile = ({ tile }: { tile: QualityTile }) => (
	<div
		className="card stat"
		style={{ padding: "18px 20px", display: "flex", flexDirection: "column", gap: 4 }}
	>
		<span className="small">{tile.label}</span>
		<span className="stat-big fit" style={fit(tile.value ?? "—", "34px")}>
			{tile.value ?? <NotMeasured />}
		</span>
		{/* Plain text color: a change in a number isn't good or bad by itself. */}
		{tile.note ? <span className="small">{tile.note}</span> : null}
	</div>
);

const Packages = ({ rows }: { rows: PackageRow[] }) => {
	const { locale, t } = useI18n();
	return (
		<Card>
			<CardTitle
				aside={
					<span className="small" style={{ marginLeft: "auto" }}>
						{t("lowest first")}
					</span>
				}
			>
				{t("Coverage by package")}
			</CardTitle>
			{rows.length ? (
				<TableScroll label={t("Coverage by package")}>
					<table className="tb">
						<thead>
							<tr>
								<th scope="col">{t("Package")}</th>
								<th scope="col" className="num">
									{t("Lines")}
								</th>
								<th scope="col" style={{ width: "40%" }}>
									{t("Covered")}
								</th>
								<th scope="col">{t("Report")}</th>
							</tr>
						</thead>
						<tbody>
							{rows.map((p) => {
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
										<td className="num small">{p.lines}</td>
										<td>
											<div
												style={{
													display: "flex",
													alignItems: "center",
													gap: 10,
												}}
											>
												<div
													className="meter"
													style={{ flex: 1, minWidth: 96 }}
													aria-hidden="true"
												>
													<div
														style={{
															width: `${Math.min(100, Math.max(0, p.share))}%`,
															height: "100%",
															borderRadius: 4,
															background: color,
														}}
													/>
												</div>
												<span
													className="mono"
													style={{
														fontSize: 13,
														minWidth: 48,
														textAlign: "right",
													}}
												>
													{p.pct}
												</span>
											</div>
										</td>
										<td>
											{p.report ? (
												<a
													href={assetPath(p.report)}
													style={{
														fontSize: 13.5,
														display: "inline-flex",
														alignItems: "center",
														minHeight: 44,
													}}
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
			<a className="guide-link" href={pathOf("coverage", locale)}>
				{t("Coverage by folder and file")}
				<ArrowIcon />
			</a>
		</Card>
	);
};

const Loc = ({ loc }: { loc: QualityModel["loc"] }) => {
	const { t } = useI18n();
	const total = loc ? loc.parts.reduce((a, p) => a + p.lines, 0) : 0;
	return (
		<Card>
			<CardTitle>{t("Lines of code")}</CardTitle>
			{loc && total > 0 ? (
				<>
					{/* The bar repeats the legend's numbers, so it's only a picture of them. */}
					<div
						aria-hidden="true"
						style={{
							display: "flex",
							gap: 2,
							height: 14,
							borderRadius: 4,
							overflow: "hidden",
						}}
					>
						{loc.parts
							.filter((p) => p.lines > 0)
							.map((p) => (
								<div
									key={p.key}
									style={{
										width: `${(p.lines / total) * 100}%`,
										minWidth: 3,
										background: p.color,
									}}
								/>
							))}
					</div>
					<ul className="legend" style={{ gap: "6px 20px" }}>
						{loc.parts.map((p) => (
							<li
								key={p.key}
								style={{ display: "flex", alignItems: "center", gap: 6 }}
							>
								<span className="sw" style={{ background: p.color, margin: 0 }} />
								{p.label} <span className="mono">{p.text}</span>
							</li>
						))}
					</ul>
					<span className="small">{loc.note}</span>
				</>
			) : (
				<Empty title={t("Not measured yet")} />
			)}
		</Card>
	);
};

const STATE_MARKS: Record<CheckState, { icon: string; cls: string } | null> = {
	ok: { icon: "✓", cls: "check-ok" },
	warn: { icon: "!", cls: "check-warn" },
	bad: { icon: "✕", cls: "check-bad" },
	info: null,
	none: null,
};

const stateWord = (state: CheckState, t: Translate): string =>
	state === "ok"
		? t("Clean")
		: state === "warn"
			? t("Review")
			: state === "bad"
				? t("Failing")
				: "";

const Checks = ({ checks }: { checks: QualityModel["checks"] }) => {
	const { t } = useI18n();
	return (
		<Card gap={4}>
			<div style={{ marginBottom: 8 }}>
				<CardTitle>{t("Checks")}</CardTitle>
			</div>
			{checks ? (
				<ul style={{ margin: 0, padding: 0, listStyle: "none" }}>
					{checks.map((c) => {
						const mark = STATE_MARKS[c.state];
						return (
							<li key={c.name} className="check-row">
								<span style={{ flex: "1 1 160px", minWidth: 0 }}>{c.name}</span>
								<span className="mono" style={{ fontSize: 14 }}>
									{c.value === "—" ? <NotMeasured /> : c.value}
								</span>
								<span
									className={mark?.cls}
									style={{
										width: 110,
										display: "inline-flex",
										alignItems: "center",
										gap: 6,
										fontSize: 13.5,
									}}
								>
									{mark ? (
										<>
											<span aria-hidden="true" style={{ fontWeight: 700 }}>
												{mark.icon}
											</span>
											{stateWord(c.state, t)}
										</>
									) : null}
								</span>
							</li>
						);
					})}
				</ul>
			) : (
				<Empty title={t("Not measured yet")} />
			)}
		</Card>
	);
};

export const Quality = ({ quality }: { quality: QualityModel }) => {
	const { t } = useI18n();
	const { latest } = quality;
	const firstRun = t("The first numbers arrive after the next merge to main.");
	return (
		<div
			className="wrap wrap-wide"
			style={{
				display: "flex",
				flexDirection: "column",
				gap: 24,
				paddingTop: 44,
				paddingBottom: 72,
			}}
		>
			<QualityNav page="quality" />
			<div style={{ display: "flex", gap: 24, alignItems: "end", flexWrap: "wrap" }}>
				<div
					style={{
						flex: "1 1 560px",
						display: "flex",
						flexDirection: "column",
						gap: 10,
						minWidth: 0,
					}}
				>
					<span className="eyebrow">{t("Code quality")}</span>
					<h1
						className="h"
						style={{ fontSize: "clamp(34px, 4.4vw, 52px)", lineHeight: 1.04 }}
					>
						{t("Measured on every merge to main.")}
					</h1>
					<p style={{ margin: 0, color: "#b8c0cc", maxWidth: 720 }}>
						{t(
							"Coverage, tests, lint and dependency checks for each merge, with the trend since the first public release. Full coverage reports open from each package."
						)}
					</p>
				</div>
				{latest ? (
					<div
						className="card"
						style={{
							padding: "14px 16px",
							display: "flex",
							flexDirection: "column",
							gap: 4,
							flex: "0 1 auto",
						}}
					>
						<span className="small">{t("Latest run")}</span>
						<span className="mono" style={{ fontSize: 14 }}>
							main · {latest.sha}
							{latest.version ? ` · ${latest.version}` : ""}
						</span>
						<span className="small">
							{latest.date}
							{latest.runUrl ? (
								<>
									{" · "}
									<a href={latest.runUrl}>{t("workflow run")}</a>
								</>
							) : null}
							{" · "}
							<a href={latest.commitUrl}>{t("commit")}</a>
						</span>
					</div>
				) : null}
			</div>

			{quality.tiles ? (
				<div className="g6">
					{quality.tiles.map((tile) => (
						<Tile key={tile.label} tile={tile} />
					))}
				</div>
			) : (
				<Empty title={t("Not measured yet")} note={firstRun} />
			)}

			<div className="g2">
				<ChartCard
					title={t("Line coverage")}
					chart={quality.coverage}
					height={240}
					empty={{ title: t("Not measured yet"), note: firstRun }}
				/>
				<ChartCard
					title={t("Tests")}
					note={t("declared test cases at each release")}
					chart={quality.tests}
					height={240}
					empty={{ title: t("Not measured yet"), note: firstRun }}
				/>
			</div>

			<div className="g2">
				<Packages rows={quality.packages} />
				<div style={{ display: "flex", flexDirection: "column", gap: 16, minWidth: 0 }}>
					<Loc loc={quality.loc} />
					<Checks checks={quality.checks} />
				</div>
			</div>

			<div
				className="card"
				style={{
					padding: "18px 22px",
					display: "flex",
					gap: "8px 14px",
					alignItems: "center",
					flexWrap: "wrap",
				}}
			>
				<span style={{ flex: "1 1 400px", color: "#b8c0cc", fontSize: 15 }}>
					{t(
						"Each merge keeps its numbers, so any two can be compared. The data is plain JSON next to the page, for anyone who wants to chart it differently."
					)}
				</span>
				<a
					href={assetPath("data/quality/history.json")}
					className="mono"
					style={{ fontSize: 13.5 }}
				>
					quality/history.json
				</a>
				<a
					href={assetPath("data/quality/latest.json")}
					className="mono"
					style={{ fontSize: 13.5 }}
				>
					quality/latest.json
				</a>
			</div>
		</div>
	);
};
