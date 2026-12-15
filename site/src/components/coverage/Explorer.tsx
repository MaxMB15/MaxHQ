// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { useEffect, useId, useMemo, useState, useSyncExternalStore } from "react";
import { COLORS } from "../../lib/chart";
import {
	buildTree,
	fileReport,
	folderPaths,
	shareOf,
	TREE_SORT_FIRST,
	treeRows,
	type FilesSummary,
	type SortKey,
	type TreeNode,
} from "../../lib/coverage";
import { parseCoverageFiles, type Count, type CoverageFiles } from "../../lib/data";
import { formatFor, type Format } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import { assetPath } from "../../lib/routes";
import { Empty } from "../Empty";
import { TableScroll } from "../TableScroll";
import { Card, CardTitle, Dash, Meter, SortHeader, useSort } from "./parts";

type State =
	| { kind: "loading" }
	| { kind: "error" }
	| { kind: "empty" }
	| { kind: "ready"; data: CoverageFiles };

/** files.json from next to the page. Missing or unreadable reads as empty; a failed request as an error. */
const load = async (): Promise<State> => {
	try {
		const response = await fetch(assetPath("data/quality/files.json"));
		if (response.status === 404) return { kind: "empty" };
		if (!response.ok) return { kind: "error" };
		const data = parseCoverageFiles(await response.json());
		return data && data.packages.some((p) => p.files.length > 0)
			? { kind: "ready", data }
			: { kind: "empty" };
	} catch {
		return { kind: "error" };
	}
};

const noSubscribe = () => () => {};

const Caret = () => (
	<svg
		className="cov-caret"
		width="12"
		height="12"
		viewBox="0 0 12 12"
		aria-hidden="true"
		style={{ flex: "none" }}
	>
		<path
			d="M4.5 2.5 8 6l-3.5 3.5"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.6"
			strokeLinecap="round"
			strokeLinejoin="round"
		/>
	</svg>
);

/** A share of counts, or null when there's nothing to count, as in a file of types only. */
const countShare = (count: Count, fmt: Format) => {
	if (count.total === 0) return null;
	const value = shareOf(count);
	return { value, text: fmt.percent(value) };
};

/** The explorer once files.json is in: a package, a filter and the folder tree. */
const Browser = ({
	data,
	reports,
	order,
}: {
	data: CoverageFiles;
	reports: Record<string, string>;
	order: string[];
}) => {
	const { t, locale } = useI18n();
	const fmt = useMemo(() => formatFor(locale), [locale]);
	const id = useId();
	// The packages in the table's order, lowest coverage first.
	const packages = useMemo(() => {
		const rank = (name: string) => {
			const i = order.indexOf(name);
			return i < 0 ? order.length : i;
		};
		return data.packages
			.filter((p) => p.files.length > 0)
			.sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name));
	}, [data, order]);
	const [name, setName] = useState(packages[0]?.name ?? "");
	const [filter, setFilter] = useState("");
	const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
	const [sort, onSort] = useSort<SortKey>({ key: "name", dir: "asc" }, TREE_SORT_FIRST);
	const pkg = packages.find((p) => p.name === name) ?? packages[0];
	const tree = useMemo(() => (pkg ? buildTree(pkg, filter) : null), [pkg, filter]);
	if (!pkg || !tree) return null;

	const color = COLORS[pkg.language];
	const folders = folderPaths(tree.root);
	const allOpen = folders.length > 0 && folders.every((path) => open.has(path));
	// A filter opens every folder it leaves, so the matches show at once.
	const reset = (nextPkg: typeof pkg, nextFilter: string) => {
		setOpen(new Set(nextFilter.trim() ? folderPaths(buildTree(nextPkg, nextFilter).root) : []));
	};
	const toggle = (path: string) => {
		const next = new Set(open);
		if (next.has(path)) next.delete(path);
		else next.add(path);
		setOpen(next);
	};
	const rows = treeRows(tree.root, open, sort);
	const filtering = filter.trim() !== "";
	// The folder the tree starts in: the one every file shown shares.
	const base = `${[pkg.name, tree.base].filter(Boolean).join("/")}/`;
	const thirdLabel = pkg.language === "typescript" ? t("Branches") : t("Regions");
	const folderReport = reports[pkg.name];
	const title = t("Files in {{package}}", { package: pkg.name });

	return (
		<>
			<div className="cov-controls">
				<label className="cov-field">
					<span className="small">{t("Package")}</span>
					<select
						value={pkg.name}
						onChange={(e) => {
							const next = packages.find((p) => p.name === e.target.value);
							if (!next) return;
							setName(next.name);
							reset(next, filter);
						}}
					>
						{packages.map((p) => (
							<option key={p.name} value={p.name}>
								{p.name} · {fmt.percent(shareOf(sumLines(p.files)))}
							</option>
						))}
					</select>
				</label>
				<label className="cov-field cov-grow">
					<span className="small">{t("Filter by path")}</span>
					<input
						type="search"
						value={filter}
						spellCheck={false}
						autoComplete="off"
						onChange={(e) => {
							setFilter(e.target.value);
							reset(pkg, e.target.value);
						}}
					/>
				</label>
				<button
					type="button"
					className="seg-btn cov-toggle-all"
					disabled={folders.length === 0}
					onClick={() => setOpen(new Set(allOpen ? [] : folders))}
				>
					{allOpen ? t("Collapse all") : t("Expand all")}
				</button>
			</div>
			<p className="small" role="status" style={{ margin: 0, overflowWrap: "anywhere" }}>
				{filtering
					? t("Matching files under {{folder}}: {{count}} of {{total}}", {
							folder: base,
							count: fmt.number(tree.shown),
							total: fmt.number(tree.total),
						})
					: t("Files under {{folder}}: {{count}}", {
							folder: base,
							count: fmt.number(tree.total),
						})}
			</p>
			{rows.length ? (
				<TableScroll label={title}>
					<table className="tb cov-tb cov-tree" aria-describedby={`${id}-note`}>
						<caption className="sr-only">{title}</caption>
						<thead>
							<tr>
								<SortHeader column="name" sort={sort} onSort={onSort}>
									{t("Name")}
								</SortHeader>
								<SortHeader column="share" sort={sort} onSort={onSort}>
									{t("Covered")}
								</SortHeader>
								<th scope="col" className="num">
									{t("Lines")}
								</th>
								<th scope="col" className="num">
									{t("Functions")}
								</th>
								<th scope="col" className="num">
									{thirdLabel}
								</th>
								<SortHeader column="uncovered" sort={sort} onSort={onSort} num>
									{t("Uncovered lines")}
								</SortHeader>
							</tr>
						</thead>
						<tbody>
							{rows.map(({ node, depth, open: isOpen }) => (
								<Row
									key={`${node.file ? "f" : "d"}:${node.path}`}
									node={node}
									depth={depth}
									open={isOpen}
									color={color}
									fmt={fmt}
									link={node.file ? fileReport(folderReport, node.path) : null}
									onToggle={toggle}
								/>
							))}
						</tbody>
					</table>
				</TableScroll>
			) : (
				<Empty title={t("No file matches this filter.")} />
			)}
			<span id={`${id}-note`} className="small">
				{t("Folders add up the files inside them. Uncovered lines are lines no test runs.")}
			</span>
		</>
	);
};

const sumLines = (files: { lines: Count }[]): Count =>
	files.reduce(
		(a, f) => ({ covered: a.covered + f.lines.covered, total: a.total + f.lines.total }),
		{
			covered: 0,
			total: 0,
		}
	);

const Row = ({
	node,
	depth,
	open,
	color,
	fmt,
	link,
	onToggle,
}: {
	node: TreeNode;
	depth: number;
	open: boolean;
	color: string;
	fmt: Format;
	link: string | null;
	onToggle: (path: string) => void;
}) => {
	const { t } = useI18n();
	const uncovered = node.lines.total - node.lines.covered;
	const lines = countShare(node.lines, fmt);
	const functions = countShare(node.functions, fmt);
	const branches = countShare(node.branches, fmt);
	const none = <Dash label={t("nothing to measure")} />;
	return (
		<tr className={node.file ? undefined : "cov-folder-row"}>
			<th scope="row" style={{ paddingLeft: 8 + depth * 20 }}>
				{node.file ? (
					link ? (
						<a href={assetPath(link)} className="mono cov-node cov-file">
							{node.name}
						</a>
					) : (
						<span className="mono cov-node cov-file">{node.name}</span>
					)
				) : (
					<button
						type="button"
						className="cov-node cov-folder"
						aria-expanded={open}
						onClick={() => onToggle(node.path)}
					>
						<Caret />
						<span className="mono">{node.name}/</span>
						<span className="small" style={{ fontWeight: 400 }}>
							{node.files === 1
								? t("1 file")
								: t("{{count}} files", { count: fmt.number(node.files) })}
						</span>
					</button>
				)}
			</th>
			<td style={{ minWidth: 160 }}>
				{lines ? <Meter share={lines} color={color} /> : none}
			</td>
			<td className="num small">
				{fmt.number(node.lines.covered)} / {fmt.number(node.lines.total)}
			</td>
			<td className="num">{functions ? functions.text : none}</td>
			<td className="num">{branches ? branches.text : none}</td>
			<td className={uncovered ? "num" : "num cov-faint"}>{fmt.number(uncovered)}</td>
		</tr>
	);
};

/**
 * Every file the tests measured, by package and folder. files.json is big
 * for a page, so the browser fetches it here rather than every page carrying
 * it. Without a script this says so, and the list of least covered files
 * stands in for it.
 */
export const Explorer = ({ files, order }: { files: FilesSummary | null; order: string[] }) => {
	const { t } = useI18n();
	const mounted = useSyncExternalStore(
		noSubscribe,
		() => true,
		() => false
	);
	const [state, setState] = useState<State>({ kind: "loading" });
	const [attempt, setAttempt] = useState(0);
	const wanted = files !== null;
	useEffect(() => {
		if (!wanted) return;
		let live = true;
		void load().then((next) => {
			if (live) setState(next);
		});
		return () => {
			live = false;
		};
	}, [wanted, attempt]);

	const body = () => {
		if (!files || state.kind === "empty") {
			return (
				<Empty
					title={t("No per-file numbers yet")}
					note={t("They arrive with the next Quality run on main.")}
				/>
			);
		}
		if (!mounted) {
			return (
				<Empty
					title={t("The file explorer needs JavaScript.")}
					note={t(
						"The least covered files above and each package's report work without it."
					)}
				/>
			);
		}
		if (state.kind === "loading") {
			return (
				<div className="empty" role="status">
					{t("Loading the file list…")}
				</div>
			);
		}
		if (state.kind === "error") {
			return (
				<div className="empty" role="alert">
					<span style={{ color: "#c9d0da" }}>
						{t("The file list couldn't be loaded.")}
					</span>
					<button
						type="button"
						className="seg-btn"
						style={{ marginTop: 8 }}
						onClick={() => {
							setState({ kind: "loading" });
							setAttempt((n) => n + 1);
						}}
					>
						{t("Try again")}
					</button>
				</div>
			);
		}
		return <Browser data={state.data} reports={files.reports} order={order} />;
	};

	return (
		<Card label="cov-files">
			<CardTitle
				id="cov-files"
				note={
					files
						? t(
								"Every file the tests measured, folder by folder. From commit {{sha}}.",
								{
									sha: files.sha,
								}
							)
						: undefined
				}
			>
				{t("Files")}
			</CardTitle>
			{body()}
		</Card>
	);
};
