// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { m, useInView, useReducedMotion } from "motion/react";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { useI18n, type Translate } from "../../lib/i18n";
import { pathOf } from "../../lib/routes";
import { repoUrl, useSite } from "../../lib/site";
import { DownloadIcon, GitHubIcon } from "../icons";

type Line = { c: string; k: string; text: string };
type Pane = { name: string; where: string; dot: string; lines: Line[] };

const panesOf = (t: Translate): Pane[] => [
	{
		name: "checkout-flow",
		where: "Claude Code · devbox / web-1",
		dot: "dot dot-busy",
		lines: [
			{ c: "k-b", k: "Read", text: "src/webhooks/payment.ts" },
			{ c: "k-b", k: "Edit", text: "src/webhooks/payment.ts  +38 −6" },
			{ c: "k-b", k: "Write", text: "src/webhooks/payment.test.ts  +71" },
			{ c: "k-y", k: "Bash", text: "pnpm test src/webhooks" },
			{ c: "k-g", k: "✓", text: t("{{count}} passed", { count: 24 }) },
			{ c: "k-m", k: "…", text: t("checking the retry ceiling") },
		],
	},
	{
		name: "api-migrations",
		where: `Codex · ${t("This Mac")}`,
		dot: "dot dot-ask",
		lines: [
			{ c: "k-b", k: "Read", text: "migrations/0036_notes.sql" },
			{ c: "k-b", k: "Write", text: "migrations/0037_leases.sql" },
			{
				c: "k-o",
				k: t("Ask"),
				text: t("run {{command}}?", { command: "cargo sqlx migrate run" }),
			},
			{ c: "k-m", k: "", text: [t("Allow once"), t("Always allow"), t("Deny")].join(" · ") },
		],
	},
	{
		name: "docs-refresh",
		where: "Cursor · Ubuntu (WSL)",
		dot: "dot dot-ready",
		lines: [
			{ c: "k-b", k: "Read", text: "guide/getting-started.md" },
			{ c: "k-b", k: "Edit", text: "guide/getting-started.md  +12 −9" },
			{ c: "k-b", k: "Edit", text: "guide/devices.md  +4 −1" },
			{ c: "k-g", k: t("Done"), text: t("updated two pages for the Windows app") },
		],
	},
];

/** How often the next line appears, in milliseconds. */
const TICK = 650;
/** Ticks in one loop: the panes fill, hold, then clear and start again. */
const CYCLE = 18;
/** The tick each pane starts on, so the three don't move in step. */
const OFFSETS = [0, 2, 4];
/**
 * The tick the page starts on: every line shown, partway through the hold.
 * The prerendered page shows the same, so the loop only takes lines away
 * once the reader has seen them.
 */
const START = 12;

/**
 * Steps the panes' lines in like a live session. It runs only while the
 * panes are on screen and the tab is visible, and never when the reader asks
 * for less motion.
 */
const useLoop = (ref: React.RefObject<HTMLElement | null>) => {
	const reduce = useReducedMotion();
	const inView = useInView(ref);
	const [tab, setTab] = useState(true);
	const [tick, setTick] = useState(START);
	useEffect(() => {
		const update = () => setTab(document.visibilityState === "visible");
		update();
		document.addEventListener("visibilitychange", update);
		return () => document.removeEventListener("visibilitychange", update);
	}, []);
	const running = !reduce && inView && tab;
	useEffect(() => {
		if (!running) return;
		const id = window.setInterval(() => setTick((n) => (n + 1) % CYCLE), TICK);
		return () => window.clearInterval(id);
	}, [running]);
	return tick;
};

export const Hero = ({ cta }: { cta: string }) => {
	const { locale, t } = useI18n();
	const site = useSite();
	const panesRef = useRef<HTMLDivElement>(null);
	const tick = useLoop(panesRef);
	const panes = panesOf(t);
	const title = [...t("Any agent. Any machine.").split(/(?<=\.)\s/), t("One window.")];
	const longest = Math.max(...title.map((line) => [...line].length));
	return (
		<div className="grid-bg">
			<section
				className="wrap wrap-wide"
				aria-labelledby="hero-title"
				style={{
					paddingTop: 72,
					paddingBottom: 80,
					display: "flex",
					flexDirection: "column",
					gap: 44,
				}}
			>
				<div style={{ display: "flex", gap: 40, alignItems: "end", flexWrap: "wrap" }}>
					{/* Each sentence of the title gets a line of its own, and the font
					    shrinks with the box and the longest line, so in every language
					    no sentence breaks midway. */}
					<div className="hero-title-box" style={{ flex: "1 1 640px" }}>
						<h1
							id="hero-title"
							className="hero-title"
							style={{ "--title-len": longest } as CSSProperties}
						>
							{title.map((line, i) => (
								<span
									key={line}
									style={
										i === title.length - 1 ? { color: "#4692f6" } : undefined
									}
								>
									{line}
								</span>
							))}
						</h1>
					</div>
					<div
						style={{
							flex: "0 1 380px",
							display: "flex",
							flexDirection: "column",
							gap: 20,
						}}
					>
						<p
							style={{
								margin: 0,
								color: "#b8c0cc",
								fontSize: 18,
								textWrap: "pretty",
							}}
						>
							{t(
								"Claude Code, Codex, Cursor and any ACP agent, on your computer, your Linux servers, their containers and WSL. Watch them on macOS, Windows or Linux, and answer from your phone when you're away."
							)}
						</p>
						<div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
							<a
								className="btn btn-p"
								href={pathOf("download", locale)}
								style={{ borderRadius: 10 }}
							>
								<DownloadIcon />
								{cta}
							</a>
							<a
								className="btn btn-s btn-ghost"
								href={repoUrl(site)}
								style={{ borderRadius: 10 }}
							>
								<GitHubIcon />
								GitHub
							</a>
						</div>
					</div>
				</div>
				<div ref={panesRef} className="panes">
					{panes.map((pane, p) => {
						const shown = tick - (OFFSETS[p] ?? 0);
						return (
							<div key={pane.name} className="pane">
								<div className="pane-h">
									<span className={pane.dot} />
									<strong style={{ color: "#f3f6fa", fontWeight: 600 }}>
										{pane.name}
									</strong>
									<span
										className="small"
										style={{
											marginLeft: "auto",
											overflow: "hidden",
											textOverflow: "ellipsis",
											whiteSpace: "nowrap",
										}}
									>
										{pane.where}
									</span>
								</div>
								<div
									className="pane-b"
									style={{ display: "flex", flexDirection: "column" }}
								>
									{pane.lines.map((line, i) => {
										const visible = i < shown;
										return (
											<m.div
												key={i}
												className="line"
												initial={false}
												animate={{
													opacity: visible ? 1 : 0,
													y: visible ? 0 : 6,
												}}
												transition={{ duration: 0.25, ease: "easeOut" }}
											>
												{line.k ? (
													<span className={line.c}>{line.k}</span>
												) : null}{" "}
												{line.text}
											</m.div>
										);
									})}
									<div
										className="line"
										style={{ marginTop: "auto" }}
										aria-hidden="true"
									>
										<span className="k-m">›</span>{" "}
										<span className="pane-caret" />
									</div>
								</div>
							</div>
						);
					})}
				</div>
				<p className="small" style={{ margin: 0 }}>
					{t("Three agents on three machines, as the app shows them.")}
				</p>
			</section>
		</div>
	);
};
