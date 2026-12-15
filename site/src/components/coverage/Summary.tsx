// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { COLORS } from "../../lib/chart";
import { LANGUAGE_NAMES, type LanguageSummary, type TestsSummary } from "../../lib/coverage";
import { fit } from "../../lib/fit";
import { useI18n } from "../../lib/i18n";
import { TableScroll } from "../TableScroll";
import { Card, Dash, Meter } from "./parts";

/** One language's coverage: lines as the headline, the other measures as meters beside it. */
export const LanguageCard = ({ summary }: { summary: LanguageSummary }) => {
	const { t } = useI18n();
	const color = COLORS[summary.language];
	const name = LANGUAGE_NAMES[summary.language];
	const id = `cov-${summary.language}`;
	return (
		<Card label={id} gap={16}>
			<h2
				id={id}
				className="h"
				style={{ fontSize: 20, fontStretch: "108%", display: "flex", alignItems: "center" }}
			>
				<span className="sw" style={{ background: color }} aria-hidden="true" />
				{name}
			</h2>
			<div className="cov-lang">
				<div className="stat cov-lang-head">
					<span className="small">{t("Line coverage")}</span>
					<span className="stat-big fit" style={fit(summary.lines?.text ?? "—", "44px")}>
						{summary.lines ? (
							summary.lines.text
						) : (
							<Dash label={t("not measured yet")} />
						)}
					</span>
					{summary.counts ? <span className="small">{summary.counts}</span> : null}
					{summary.note ? <span className="small">{summary.note}</span> : null}
				</div>
				{summary.meters.length ? (
					<dl className="cov-meters">
						{summary.meters.map((m) => (
							<div key={m.key}>
								<dt>{m.label}</dt>
								<dd>
									<Meter share={m.share} color={color} min={48} />
								</dd>
							</div>
						))}
					</dl>
				) : summary.lines ? null : (
					<span className="small" style={{ alignSelf: "center" }}>
						{t("Coverage is measured on each merge to main.")}
					</span>
				)}
			</div>
		</Card>
	);
};

const Failed = ({ value, failing }: { value: string; failing: boolean }) =>
	failing ? (
		<span className="check-bad">
			<span aria-hidden="true" style={{ fontWeight: 700 }}>
				✕{" "}
			</span>
			{value}
		</span>
	) : (
		<>{value}</>
	);

/** What passed, failed and was skipped, by suite when the record counts them. */
export const TestsCard = ({ tests }: { tests: TestsSummary }) => {
	const { t } = useI18n();
	const figures = [
		{ key: "passed", label: t("Passed"), value: tests.passed },
		{ key: "failed", label: t("Failed"), value: tests.failed },
		{ key: "skipped", label: t("Skipped"), value: tests.skipped },
	];
	return (
		<Card label="cov-tests" gap={14}>
			<h2 id="cov-tests" className="h" style={{ fontSize: 20, fontStretch: "108%" }}>
				{t("Tests")}
			</h2>
			<dl className="cov-figures">
				{figures.map((f) => (
					<div key={f.key} className="stat">
						<dt className="small">{f.label}</dt>
						<dd className="stat-big fit" style={fit(f.value ?? "—", "30px")}>
							{f.value === null ? (
								<Dash label={t("not measured yet")} />
							) : f.key === "failed" ? (
								<Failed value={f.value} failing={tests.failing} />
							) : (
								f.value
							)}
						</dd>
					</div>
				))}
			</dl>
			<TableScroll label={t("Tests by suite")}>
				<table className="tb cov-tb">
					<caption className="sr-only">{t("Tests by suite")}</caption>
					<thead>
						<tr>
							<th scope="col">{t("Suite")}</th>
							<th scope="col" className="num">
								{t("Passed")}
							</th>
							<th scope="col" className="num">
								{t("Failed")}
							</th>
							<th scope="col" className="num">
								{t("Skipped")}
							</th>
						</tr>
					</thead>
					<tbody>
						{tests.rows.map((row) => (
							<tr key={row.key}>
								<th scope="row" style={{ fontWeight: 400 }}>
									<span
										className="sw"
										style={{ background: row.color }}
										aria-hidden="true"
									/>
									<span
										className={row.mono ? "mono" : undefined}
										style={{ fontSize: row.mono ? 13.5 : undefined }}
									>
										{row.name}
									</span>
									<span className="mono cov-tool">{row.tool}</span>
								</th>
								{[row.passed, row.failed, row.skipped].map((value, i) => (
									<td key={i} className="num">
										{value === null ? (
											<Dash label={t("not measured yet")} />
										) : i === 1 ? (
											<Failed value={value} failing={row.failing} />
										) : (
											value
										)}
									</td>
								))}
							</tr>
						))}
					</tbody>
				</table>
			</TableScroll>
			{tests.bySuite ? null : (
				<span className="small">
					{t("This run counted passed tests by language only.")}
				</span>
			)}
		</Card>
	);
};
