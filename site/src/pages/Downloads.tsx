// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { useState } from "react";
import { ChartCard } from "../components/charts/ChartCard";
import { Empty } from "../components/Empty";
import { QualityNav } from "../components/QualityNav";
import { TableScroll } from "../components/TableScroll";
import { fit } from "../lib/fit";
import { boldParts, useI18n } from "../lib/i18n";
import { assetPath } from "../lib/routes";
import { RANGES, type DownloadsModel, type Range } from "../lib/stats";

const Bold = ({ text }: { text: string }) => (
	<span>
		{boldParts(text).map((part, i) =>
			part.bold ? (
				<strong key={i} style={{ color: "#f3f6fa" }}>
					{part.text}
				</strong>
			) : (
				part.text
			)
		)}
	</span>
);

export const Downloads = ({ downloads }: { downloads: DownloadsModel }) => {
	const { t } = useI18n();
	const [range, setRange] = useState<Range>(30);
	const daily = downloads.daily[range];
	const none = t("No downloads counted yet");
	const firstSnapshot = t("The counts appear after the daily job first runs.");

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
			<QualityNav page="downloads" />
			<div style={{ display: "flex", gap: "12px 24px", alignItems: "end", flexWrap: "wrap" }}>
				<div
					style={{
						flex: "1 1 560px",
						display: "flex",
						flexDirection: "column",
						gap: 10,
						minWidth: 0,
					}}
				>
					<span className="eyebrow">{t("Downloads")}</span>
					<h1
						className="h"
						style={{ fontSize: "clamp(34px, 4.4vw, 52px)", lineHeight: 1.04 }}
					>
						{t("Who's downloading what.")}
					</h1>
					<p style={{ margin: 0, color: "#b8c0cc", maxWidth: 720 }}>
						{t(
							"GitHub counts every release file. A daily job reads the counts, sorts them into installs, updates and daemon downloads, and keeps one snapshot a day."
						)}
					</p>
				</div>
				{downloads.asOf ? (
					<span className="small">
						{t("Counts as of {{date}}", { date: downloads.asOf })}
					</span>
				) : null}
			</div>

			{downloads.tiles ? (
				<div className="g4">
					{downloads.tiles.map((tile) => (
						<div
							key={tile.label}
							className="card stat"
							style={{
								padding: 20,
								display: "flex",
								flexDirection: "column",
								gap: 6,
								minWidth: 0,
							}}
						>
							<span className="small">{tile.label}</span>
							<span
								className="stat-big fit"
								style={{
									...fit(tile.value, "clamp(34px, 4vw, 44px)"),
									lineHeight: 1.05,
								}}
							>
								{tile.value}
							</span>
							<span style={{ color: "#b8c0cc", fontSize: 14 }}>{tile.note}</span>
						</div>
					))}
				</div>
			) : (
				<Empty title={none} note={firstSnapshot} />
			)}

			<div className="g2 g2-lead">
				<ChartCard
					title={t("By release")}
					note={t("hover a bar for its numbers")}
					chart={downloads.byRelease}
					height={240}
					empty={{ title: none, note: firstSnapshot }}
				/>
				<section
					className="card"
					aria-labelledby="by-platform"
					style={{
						padding: 22,
						display: "flex",
						flexDirection: "column",
						gap: 12,
						minWidth: 0,
					}}
				>
					<h2
						id="by-platform"
						className="h"
						style={{ fontSize: 20, fontStretch: "108%" }}
					>
						{t("By platform")}
					</h2>
					{downloads.platforms ? (
						<TableScroll label={t("By platform")}>
							<table className="tb">
								<thead>
									<tr>
										<th scope="col">{t("Installer")}</th>
										<th scope="col" className="num">
											{t("Downloads")}
										</th>
									</tr>
								</thead>
								<tbody>
									{downloads.platforms.map((p) => (
										<tr key={p.name}>
											<th scope="row" style={{ whiteSpace: "normal" }}>
												{p.name}
												<div
													className="mono small"
													style={{
														fontWeight: 400,
														overflowWrap: "anywhere",
													}}
												>
													{p.file}
												</div>
											</th>
											<td className="num">{p.count}</td>
										</tr>
									))}
								</tbody>
							</table>
						</TableScroll>
					) : (
						<Empty title={none} />
					)}
				</section>
			</div>

			<ChartCard
				title={t("Installs per day")}
				note={t("Daily history starts on the first snapshot.")}
				chart={daily}
				height={200}
				empty={{
					title: t("Not enough days yet"),
					note: t("A day shows once there's a snapshot before it to compare with."),
				}}
				controls={
					daily ? (
						<div
							role="group"
							aria-label={t("Range")}
							style={{ display: "flex", gap: 6 }}
						>
							{RANGES.map((r) => (
								<button
									key={r}
									type="button"
									className="seg-btn"
									aria-pressed={r === range}
									onClick={() => setRange(r)}
								>
									{t("{{count}} days", { count: r })}
								</button>
							))}
						</div>
					) : null
				}
			/>

			<section
				className="card"
				aria-labelledby="numbers-mean"
				style={{ padding: 22, display: "flex", flexDirection: "column", gap: 10 }}
			>
				<h2 id="numbers-mean" className="h" style={{ fontSize: 20, fontStretch: "108%" }}>
					{t("What the numbers mean")}
				</h2>
				<div
					style={{
						display: "grid",
						gridTemplateColumns: "repeat(auto-fit, minmax(min(260px, 100%), 1fr))",
						gap: 18,
						color: "#b8c0cc",
						fontSize: 15,
					}}
				>
					<Bold
						text={t(
							"<b>Installers</b> are the .dmg, setup, MSI, AppImage, .deb and .rpm files, and the APK once a release carries it. On Windows and Linux the app's updater downloads the same file, so those counts include updates."
						)}
					/>
					<Bold
						text={t(
							"<b>In-app updates</b> are the Mac update archives the app fetches by itself. <b>maxd</b> counts the daemon's own files, for Linux, Windows and Macs."
						)}
					/>
					<Bold
						text={t(
							"<b>Update checks</b> are how often installed apps asked for a newer version. GitHub counts bots and repeat downloads too, so treat every number as an upper bound."
						)}
					/>
				</div>
			</section>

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
						"The counts are plain JSON next to the page, for anyone who wants to chart them differently."
					)}
				</span>
				<a
					href={assetPath("data/downloads/history.json")}
					className="mono"
					style={{ fontSize: 13.5 }}
				>
					downloads/history.json
				</a>
				<a
					href={assetPath("data/downloads/latest.json")}
					className="mono"
					style={{ fontSize: 13.5 }}
				>
					downloads/latest.json
				</a>
			</div>
		</div>
	);
};
