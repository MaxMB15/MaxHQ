// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { useI18n } from "../../lib/i18n";
import { pathOf } from "../../lib/routes";
import { ArrowIcon } from "../icons";
import { Reveal } from "../Reveal";
import { SectionHead } from "../SectionHead";

const vendor = { fontWeight: 700, fontStretch: "112%", fontSize: 22, color: "#c9d0da" } as const;
const cardTitle = { fontSize: 22, fontStretch: "110%" } as const;
const body = { margin: 0, color: "#b8c0cc" } as const;

/** The agents MaxHQ runs, as plain names: no logos to license. */
export const VendorStrip = () => {
	const { t } = useI18n();
	return (
		<section aria-label={t("Agents it runs")} style={{ padding: "48px 0 24px" }}>
			<div
				className="wrap"
				style={{
					display: "flex",
					flexWrap: "wrap",
					justifyContent: "center",
					alignItems: "center",
					gap: "14px 40px",
				}}
			>
				<span className="small">{t("Runs")}</span>
				<span style={vendor}>Claude Code</span>
				<span style={vendor}>Codex</span>
				<span style={vendor}>Cursor</span>
				<span style={{ ...vendor, color: "#8b94a3" }}>{t("any ACP agent")}</span>
				<span style={{ ...vendor, color: "#8b94a3" }}>{t("local models")}</span>
			</div>
		</section>
	);
};

export const Features = () => {
	const { locale, t } = useI18n();
	const agents = [
		{
			name: "checkout-flow",
			where: "Claude Code · devbox / web-1",
			state: t("Working"),
			dot: "dot dot-busy",
		},
		{
			name: "api-migrations",
			where: `Codex · ${t("This Mac")}`,
			state: t("Needs you"),
			dot: "dot dot-ask",
		},
		{
			name: "docs-refresh",
			where: "Cursor · Ubuntu (WSL)",
			state: t("Ready"),
			dot: "dot dot-ready",
		},
		{
			name: "flaky-tests",
			where: "Claude Code · devbox",
			state: t("Working"),
			dot: "dot dot-busy",
		},
	];
	// Illustrations of the app's meters, not anyone's real usage.
	const meters = [
		{
			name: "Claude",
			label: t("weekly · {{pct}}", { pct: "42%" }),
			width: "42%",
			color: "#4692f6",
		},
		{
			name: "Codex",
			label: t("5-hour · {{pct}}", { pct: "18%" }),
			width: "18%",
			color: "#3fb37f",
		},
	];
	return (
		<section id="features" aria-labelledby="features-title" style={{ padding: "96px 0" }}>
			<div className="wrap" style={{ display: "flex", flexDirection: "column", gap: 44 }}>
				<SectionHead
					id="features-title"
					eyebrow={t("What it does")}
					title={t("A control room for agents that don't all live on your laptop.")}
				/>
				<Reveal className="bento">
					<div className="card b4">
						<h3 className="h" style={cardTitle}>
							{t("Every agent in one list")}
						</h3>
						<p style={body}>
							{t(
								"Each agent shows what it's doing, where it runs and whether it needs you. Status has a shape as well as a color."
							)}
						</p>
						<ul
							style={{
								display: "flex",
								flexDirection: "column",
								gap: 8,
								margin: 0,
								padding: 0,
								listStyle: "none",
							}}
						>
							{agents.map((a) => (
								<li
									key={a.name}
									style={{
										display: "flex",
										alignItems: "center",
										gap: "6px 12px",
										padding: "10px 14px",
										borderRadius: 12,
										background: "#12161c",
										border: "1px solid #1c2129",
										flexWrap: "wrap",
									}}
								>
									<span className={a.dot} />
									<strong
										style={{ color: "#f3f6fa", fontWeight: 600, minWidth: 140 }}
									>
										{a.name}
									</strong>
									<span className="small" style={{ flex: 1 }}>
										{a.where}
									</span>
									<span className="chip">{a.state}</span>
								</li>
							))}
						</ul>
					</div>

					<div className="card b2">
						<h3 className="h" style={cardTitle}>
							{t("Prompts come to you")}
						</h3>
						<p style={body}>
							{t(
								"Permission requests wait at the top. Allow once, allow a command for good, or deny."
							)}
						</p>
						<div
							style={{
								marginTop: "auto",
								border: "1px solid rgb(240 138 60 / .45)",
								background: "rgb(240 138 60 / .08)",
								borderRadius: 14,
								padding: 14,
								display: "flex",
								flexDirection: "column",
								gap: 10,
							}}
						>
							<div
								className="small"
								style={{ display: "flex", alignItems: "center", gap: 10 }}
							>
								<span className="dot dot-ask" />
								api-migrations · Codex
							</div>
							<div className="mono" style={{ fontSize: 13, color: "#e8ecf2" }}>
								cargo sqlx migrate run
							</div>
							<div style={{ display: "flex", gap: 8 }}>
								<span
									className="chip"
									style={{
										color: "#071225",
										background: "#4692f6",
										borderColor: "#4692f6",
									}}
								>
									{t("Allow")}
								</span>
								<span className="chip">{t("Deny")}</span>
							</div>
						</div>
					</div>

					<div className="card b2" style={{ gap: 16 }}>
						<h3 className="h" style={cardTitle}>
							{t("Restart-proof")}
						</h3>
						<p style={body}>
							{t(
								"Quit, update or restart MaxHQ while agents work, and they keep going. Reboot, and each machine brings its agents back and tells you once if it cut any off."
							)}
						</p>
						<div
							style={{
								marginTop: "auto",
								display: "flex",
								flexDirection: "column",
								gap: 8,
							}}
						>
							<div className="tool" style={{ justifyContent: "space-between" }}>
								<span>MaxHQ</span>
								<span style={{ color: "#7a8391" }}>{t("quit")}</span>
							</div>
							<div className="tool" style={{ justifyContent: "space-between" }}>
								<span>maxd</span>
								<span style={{ color: "#e8c547" }}>{t("restarting")}</span>
							</div>
							<div
								className="tool"
								style={{
									justifyContent: "space-between",
									borderColor: "rgb(63 179 127 / .4)",
								}}
							>
								<span>holder · claude</span>
								<span style={{ color: "#3fb37f" }}>{t("still working")}</span>
							</div>
						</div>
					</div>

					<div className="card b2" style={{ gap: 16 }}>
						<h3 className="h" style={cardTitle}>
							{t("Limits at a glance")}
						</h3>
						<p style={body}>
							{t(
								"See how much of your Claude and Codex rate limits you've used before you start the next run."
							)}
						</p>
						<div
							style={{
								marginTop: "auto",
								display: "flex",
								flexDirection: "column",
								gap: 12,
							}}
						>
							{meters.map((meter) => (
								<div
									key={meter.name}
									style={{ display: "flex", flexDirection: "column", gap: 6 }}
								>
									<div
										style={{
											display: "flex",
											justifyContent: "space-between",
											fontSize: 14,
										}}
									>
										<span>{meter.name}</span>
										<span className="mono small">{meter.label}</span>
									</div>
									<div className="meter">
										<div
											style={{
												width: meter.width,
												height: "100%",
												background: meter.color,
												borderRadius: 4,
											}}
										/>
									</div>
								</div>
							))}
						</div>
					</div>

					<div className="card b2" style={{ gap: 16 }}>
						<h3 className="h" style={cardTitle}>
							{t("Containers on tap")}
						</h3>
						<p style={body}>
							{t(
								"Create Incus workspaces on a Linux host, with snapshots and egress rules, and give each agent its own."
							)}
						</p>
						<div
							style={{ marginTop: "auto", display: "flex", flexWrap: "wrap", gap: 8 }}
						>
							<span className="chip">
								<span className="dot dot-ready" />
								web-1
							</span>
							<span className="chip">
								<span className="dot dot-off" />
								api
							</span>
							<span className="chip">
								<span className="dot dot-ready" />
								ml-sandbox
							</span>
							<span className="chip mono">{t("+ snapshot")}</span>
						</div>
					</div>

					<div className="card b3" style={{ gap: 16 }}>
						<h3 className="h" style={cardTitle}>
							{t("Agents that run agents")}
						</h3>
						<p style={body}>
							{t(
								"Ask the dispatcher in plain words. Safe changes happen at once with Undo, and risky ones wait in a plan you confirm. Agents you allow can start, message and wait on others, on any device."
							)}
						</p>
						<div
							style={{
								marginTop: "auto",
								display: "flex",
								alignItems: "center",
								gap: 10,
								flexWrap: "wrap",
							}}
						>
							<span
								className="chip"
								style={{ borderColor: "rgb(160 124 240 / .5)", color: "#c3a6ff" }}
							>
								dispatcher
							</span>
							<span className="flow" style={{ maxWidth: 60 }} />
							<span className="chip">
								<span className="dot dot-busy" />
								tests
							</span>
							<span className="chip">
								<span className="dot dot-busy" />
								migration
							</span>
							<span className="chip">
								<span className="dot dot-ready" />
								review
							</span>
						</div>
					</div>

					<div className="card b3" style={{ gap: 16 }}>
						<h3 className="h" style={cardTitle}>
							{t("Test machines on loan")}
						</h3>
						<p style={body}>
							{t(
								"Lend an agent a Linux container, a macOS VM, the iOS Simulator or the Android emulator, and take it back when it's done."
							)}
						</p>
						<div
							style={{ marginTop: "auto", display: "flex", flexWrap: "wrap", gap: 8 }}
						>
							<span className="chip">{t("Linux container")}</span>
							<span className="chip">{t("macOS VM")}</span>
							<span className="chip">iOS Simulator</span>
							<span className="chip">{t("Android emulator")}</span>
						</div>
					</div>
				</Reveal>
				<div className="more-row">
					<p style={{ margin: 0, color: "#b8c0cc" }}>
						{t(
							"Pull and merge requests, scheduled tasks, notes, terminals, ports, skills, local models and more."
						)}
					</p>
					<a className="btn btn-s" href={pathOf("features", locale)}>
						{t("See every feature")}
						<ArrowIcon />
					</a>
				</div>
			</div>
		</section>
	);
};
