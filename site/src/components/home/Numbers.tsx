// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import type { Numbers as Figures } from "../../lib/home";
import { fit } from "../../lib/fit";
import { useI18n } from "../../lib/i18n";
import { pathOf } from "../../lib/routes";
import { Reveal } from "../Reveal";

const SIZE = "clamp(40px, 5vw, 60px)";

/**
 * A few figures from the latest quality and download data. A figure whose
 * data is missing shows a dash, never a guess.
 */
export const Numbers = ({ numbers }: { numbers: Figures }) => {
	const { locale, t } = useI18n();
	const tiles = [
		{ value: numbers.tests, label: t("tests in the repository") },
		{ value: numbers.lines, label: t("lines of Rust and TypeScript") },
		{
			value: numbers.releases?.count ?? null,
			label: numbers.releases
				? t("releases since {{date}}", { date: numbers.releases.since })
				: t("releases"),
		},
		{ value: "MIT", label: t("license") },
	];
	return (
		<section
			aria-labelledby="numbers-title"
			style={{ padding: "80px 0", borderTop: "1px solid #1c2129" }}
		>
			<div className="wrap" style={{ display: "flex", flexDirection: "column", gap: 32 }}>
				<div style={{ display: "flex", alignItems: "end", gap: 20, flexWrap: "wrap" }}>
					<div
						style={{
							display: "flex",
							flexDirection: "column",
							gap: 10,
							flex: "1 1 420px",
						}}
					>
						<span className="eyebrow">{t("Built in the open")}</span>
						<h2
							id="numbers-title"
							className="h"
							style={{ fontSize: "clamp(28px, 3.4vw, 40px)", lineHeight: 1.08 }}
						>
							{t("Every merge to main is measured.")}
						</h2>
					</div>
					<div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
						<a className="btn btn-s" href={pathOf("quality", locale)}>
							{t("Code quality")}
						</a>
						<a className="btn btn-s" href={pathOf("downloads", locale)}>
							{t("Download stats")}
						</a>
					</div>
				</div>
				<Reveal
					style={{
						display: "grid",
						gridTemplateColumns: "repeat(auto-fit, minmax(min(200px, 100%), 1fr))",
						gap: 16,
					}}
				>
					{tiles.map((tile) => (
						<div
							key={tile.label}
							className="card stat"
							style={{
								padding: 24,
								display: "flex",
								flexDirection: "column",
								gap: 10,
							}}
						>
							{tile.value === null ? (
								<span
									className="k fit"
									style={{ ...fit("—", SIZE), color: "#7a8391" }}
								>
									<span aria-hidden="true">—</span>
									<span className="sr-only">{t("not measured yet")}</span>
								</span>
							) : (
								<span className="k fit" style={fit(tile.value, SIZE)}>
									{tile.value}
								</span>
							)}
							<span className="small">{tile.label}</span>
						</div>
					))}
				</Reveal>
				<p className="small" style={{ margin: 0 }}>
					{numbers.countedOn
						? t("Counted from the repository on {{date}}.", { date: numbers.countedOn })
						: t("The first count runs after the next merge to main.")}
				</p>
			</div>
		</section>
	);
};
