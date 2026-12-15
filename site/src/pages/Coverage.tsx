// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { useState } from "react";
import { ChartCard } from "../components/charts/ChartCard";
import { Explorer } from "../components/coverage/Explorer";
import { LeastCovered } from "../components/coverage/LeastCovered";
import { PackageTable } from "../components/coverage/PackageTable";
import { LatestRunCard } from "../components/coverage/parts";
import { LanguageCard, TestsCard } from "../components/coverage/Summary";
import { Empty } from "../components/Empty";
import { QualityNav } from "../components/QualityNav";
import type { CoverageModel, Metric } from "../lib/coverage";
import { useI18n } from "../lib/i18n";
import { assetPath } from "../lib/routes";

/** Coverage over the releases, one measure at a time, with a button for each. */
const Trend = ({ trend }: { trend: CoverageModel["trend"] }) => {
	const { t } = useI18n();
	const [metric, setMetric] = useState<Metric>("lines");
	const option = trend.find((o) => o.key === metric) ?? trend[0];
	return (
		<ChartCard
			title={t("Coverage over time")}
			note={t("one point per release")}
			chart={option?.chart ?? null}
			height={240}
			empty={{
				title: t("Not measured yet"),
				note: t("The first numbers arrive after the next merge to main."),
			}}
			controls={
				trend.length > 1 ? (
					// data-toggle: without a script the buttons can't switch, so they hide.
					<div
						role="group"
						aria-label={t("Measure")}
						data-toggle
						style={{ display: "flex", gap: 6, flexWrap: "wrap" }}
					>
						{trend.map((o) => (
							<button
								key={o.key}
								type="button"
								className="seg-btn"
								aria-pressed={o.key === option?.key}
								onClick={() => setMetric(o.key)}
							>
								{o.label}
							</button>
						))}
					</div>
				) : null
			}
		/>
	);
};

/** Test coverage by language, package, folder and file, with the tests that measured it. */
export const Coverage = ({ coverage }: { coverage: CoverageModel }) => {
	const { t } = useI18n();
	const { latest } = coverage;
	return (
		<div
			className="wrap wrap-wide"
			style={{
				display: "flex",
				flexDirection: "column",
				gap: 24,
				paddingTop: 28,
				paddingBottom: 72,
			}}
		>
			<QualityNav page="coverage" />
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
						{t("Test coverage, down to the file.")}
					</h1>
					<p style={{ margin: 0, color: "#b8c0cc", maxWidth: 720 }}>
						{t(
							"Line, function and branch coverage for every package, folder and file, measured on each merge to main."
						)}
					</p>
				</div>
				{latest ? <LatestRunCard latest={latest} /> : null}
			</div>

			{coverage.summary && coverage.tests ? (
				<>
					<div className="g2">
						{coverage.summary.map((s) => (
							<LanguageCard key={s.language} summary={s} />
						))}
					</div>
					<div className="g2">
						<TestsCard tests={coverage.tests} />
						<Trend trend={coverage.trend} />
					</div>
				</>
			) : (
				<>
					<Empty
						title={t("Not measured yet")}
						note={t("The first numbers arrive after the next merge to main.")}
					/>
					<Trend trend={coverage.trend} />
				</>
			)}

			<PackageTable rows={coverage.packages} />
			<LeastCovered files={coverage.files} />
			<Explorer files={coverage.files} order={coverage.packages.map((p) => p.name)} />

			{/* Only for files the site has, so neither link can be broken. */}
			{coverage.files ? (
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
							"The numbers per file are plain JSON next to the page, replaced on each run. Each merge's totals stay in the history."
						)}
					</span>
					<a
						href={assetPath("data/quality/files.json")}
						className="mono cov-link"
						style={{ fontSize: 13.5 }}
					>
						quality/files.json
					</a>
					{latest ? (
						<a
							href={assetPath("data/quality/history.json")}
							className="mono cov-link"
							style={{ fontSize: 13.5 }}
						>
							quality/history.json
						</a>
					) : null}
				</div>
			) : null}
		</div>
	);
};
