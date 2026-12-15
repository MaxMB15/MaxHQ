// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { useState, type ReactNode } from "react";
import type { Share } from "../../lib/coverage";
import { useI18n } from "../../lib/i18n";
import type { LatestRun } from "../../lib/quality";

export const Card = ({
	children,
	gap = 12,
	label,
}: {
	children: ReactNode;
	gap?: number;
	/** The id of the card's heading, so the card is a named region. */
	label?: string;
}) => (
	<section
		className="card"
		aria-labelledby={label}
		style={{ padding: 22, display: "flex", flexDirection: "column", gap, minWidth: 0 }}
	>
		{children}
	</section>
);

export const CardTitle = ({
	children,
	id,
	note,
	aside,
}: {
	children: ReactNode;
	id?: string;
	note?: ReactNode;
	aside?: ReactNode;
}) => (
	<div style={{ display: "flex", alignItems: "center", gap: "8px 12px", flexWrap: "wrap" }}>
		<div
			style={{
				display: "flex",
				flexDirection: "column",
				gap: 2,
				flex: "1 1 200px",
				minWidth: 0,
			}}
		>
			<h2 id={id} className="h" style={{ fontSize: 20, fontStretch: "108%" }}>
				{children}
			</h2>
			{note ? <span className="small">{note}</span> : null}
		</div>
		{aside}
	</div>
);

/** A bar for a share, in the color of what it measures, with the number beside it. */
export const Meter = ({
	share,
	color,
	min = 72,
}: {
	share: Share;
	color: string;
	/** The bar's narrowest width, in pixels. */
	min?: number;
}) => (
	<div className="cov-meter">
		<div className="meter" style={{ flex: 1, minWidth: min }} aria-hidden="true">
			<div
				style={{
					width: `${Math.min(100, Math.max(0, share.value))}%`,
					height: "100%",
					borderRadius: 4,
					background: color,
				}}
			/>
		</div>
		<span className="mono cov-pct">{share.text}</span>
	</div>
);

/** A dash for a number that isn't known, and words for a screen reader. */
export const Dash = ({ label }: { label: string }) => (
	<span className="cov-faint">
		<span aria-hidden="true">—</span>
		<span className="sr-only">{label}</span>
	</span>
);

export type SortDir = "asc" | "desc";
export type SortState<K extends string> = { key: K; dir: SortDir };

/**
 * A sort order a table's headers change. A column sorts its own way first,
 * such as lowest coverage first, and a second press turns it around.
 */
export const useSort = <K extends string>(
	initial: SortState<K>,
	first: Record<K, SortDir>
): [SortState<K>, (key: K) => void] => {
	const [sort, setSort] = useState(initial);
	const change = (key: K) =>
		setSort((s) =>
			s.key === key
				? { key, dir: s.dir === "asc" ? "desc" : "asc" }
				: { key, dir: first[key] }
		);
	return [sort, change];
};

const Arrow = ({ dir }: { dir: SortDir | null }) => (
	<svg
		width="10"
		height="12"
		viewBox="0 0 10 12"
		aria-hidden="true"
		style={{ flex: "none", opacity: dir ? 1 : 0.45 }}
	>
		<path
			d="M2 4.5 5 1.5l3 3"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.5"
			strokeLinecap="round"
			strokeLinejoin="round"
			opacity={dir === "desc" ? 0.35 : 1}
		/>
		<path
			d="M2 7.5 5 10.5l3-3"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.5"
			strokeLinecap="round"
			strokeLinejoin="round"
			opacity={dir === "asc" ? 0.35 : 1}
		/>
	</svg>
);

/**
 * A column heading that sorts the table. The heading says how the table is
 * sorted, as aria-sort, and the button inside it changes that.
 */
export const SortHeader = <K extends string>({
	column,
	sort,
	onSort,
	num,
	children,
}: {
	column: K;
	sort: SortState<K>;
	onSort: (key: K) => void;
	num?: boolean;
	children: string;
}) => {
	const active = sort.key === column;
	return (
		<th
			scope="col"
			className={num ? "num" : undefined}
			aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : undefined}
		>
			<button type="button" className="cov-sort" onClick={() => onSort(column)}>
				{children}
				<Arrow dir={active ? sort.dir : null} />
			</button>
		</th>
	);
};

/** The card beside the heading that names the run the numbers came from. */
export const LatestRunCard = ({ latest }: { latest: LatestRun }) => {
	const { t } = useI18n();
	return (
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
	);
};
