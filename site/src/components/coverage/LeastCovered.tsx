// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { COLORS } from "../../lib/chart";
import { LANGUAGE_NAMES, type FilesSummary } from "../../lib/coverage";
import { useI18n } from "../../lib/i18n";
import { assetPath } from "../../lib/routes";
import { Empty } from "../Empty";
import { TableScroll } from "../TableScroll";
import { Card, CardTitle, Meter } from "./parts";

/**
 * The files with the most lines no test reaches, across every package. The
 * page carries this list itself, so it shows without a script.
 */
export const LeastCovered = ({ files }: { files: FilesSummary | null }) => {
	const { t } = useI18n();
	const title = t("Least covered files");
	return (
		<Card label="cov-least">
			<CardTitle id="cov-least" note={t("The files with the most lines no test reaches.")}>
				{title}
			</CardTitle>
			{files && files.least.length ? (
				<TableScroll label={title}>
					<table className="tb cov-tb">
						<caption className="sr-only">{title}</caption>
						<thead>
							<tr>
								<th scope="col">{t("File")}</th>
								<th scope="col" className="num">
									{t("Uncovered lines")}
								</th>
								<th scope="col" className="num">
									{t("Lines")}
								</th>
								<th scope="col">{t("Covered")}</th>
							</tr>
						</thead>
						<tbody>
							{files.least.map((f) => (
								<tr key={`${f.package}/${f.path}`}>
									<th scope="row" style={{ fontWeight: 400 }}>
										<span className="cov-path">
											<span
												className="sw"
												style={{ background: COLORS[f.language] }}
												aria-hidden="true"
											/>
											<span className="mono cov-faint">{f.package}/</span>
											{f.report ? (
												<a href={assetPath(f.report)} className="mono">
													{f.path}
												</a>
											) : (
												<span className="mono">{f.path}</span>
											)}
											<span className="sr-only">
												{" "}
												({LANGUAGE_NAMES[f.language]})
											</span>
										</span>
									</th>
									<td className="num">{f.uncovered}</td>
									<td className="num small">{f.lines}</td>
									<td style={{ minWidth: 160 }}>
										<Meter share={f.share} color={COLORS[f.language]} />
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</TableScroll>
			) : files ? (
				<Empty title={t("Every measured line is covered.")} />
			) : (
				<Empty
					title={t("No per-file numbers yet")}
					note={t("They arrive with the next Quality run on main.")}
				/>
			)}
		</Card>
	);
};
