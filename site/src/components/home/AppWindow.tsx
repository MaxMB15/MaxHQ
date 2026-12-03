// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { m, useReducedMotion, useScroll, useTransform } from "motion/react";
import { useRef, useSyncExternalStore } from "react";
import { useI18n } from "../../lib/i18n";

const noSubscribe = () => () => {};

type Row = { name: string; dot: string; note?: string; indent?: boolean; sel?: boolean };

/**
 * The app as it looks with five agents running. Every name and number in it
 * is part of the picture, not a measurement.
 */
export const AppWindow = () => {
	const { t } = useI18n();
	const ref = useRef<HTMLDivElement>(null);
	const reduce = useReducedMotion();
	// The prerendered page shows the window flat; the tilt starts once the
	// script runs, so a reader without it sees the same window. Hydration
	// reads the server value, then React renders again with the browser one.
	const mounted = useSyncExternalStore(
		noSubscribe,
		() => true,
		() => false
	);
	const { scrollYProgress } = useScroll({ target: ref, offset: ["start end", "start 35%"] });
	const rotateX = useTransform(scrollYProgress, [0, 1], [20, 0]);
	const scale = useTransform(scrollYProgress, [0, 1], [0.82, 1]);
	const y = useTransform(scrollYProgress, [0, 1], [40, 0]);
	const tilt = mounted && !reduce;

	const devices: Row[] = [
		{ name: t("This Mac"), dot: "dot dot-ready" },
		{ name: "devbox", dot: "dot dot-ready", note: "Linux" },
		{ name: "web-1", dot: "dot dot-ready", note: "Incus", indent: true },
		{ name: "api", dot: "dot dot-off", note: t("stopped"), indent: true },
		{ name: "Ubuntu", dot: "dot dot-linked", note: "WSL" },
	];
	const agents: Row[] = [
		{ name: "checkout-flow", dot: "dot dot-busy", note: "Claude", sel: true },
		{ name: "api-migrations", dot: "dot dot-ask", note: "Codex" },
		{ name: "docs-refresh", dot: "dot dot-ready", note: "Cursor" },
		{ name: "flaky-tests", dot: "dot dot-busy", note: "Claude" },
		{ name: "release-notes", dot: "dot dot-ready", note: "Codex" },
	];
	const small = { minHeight: 36, padding: "0 14px", fontSize: 14, borderRadius: 10 };

	return (
		<section aria-label={t("The MaxHQ app")} style={{ padding: "24px 0 40px" }}>
			<div className="wrap" style={{ perspective: 1400 }}>
				<m.div
					ref={ref}
					className="window"
					role="img"
					aria-label={t(
						"The MaxHQ window: a list of devices and agents on the left, and the checkout-flow agent asking to run pnpm test on the right."
					)}
					style={tilt ? { rotateX, scale, y } : undefined}
				>
					<div
						style={{
							display: "flex",
							alignItems: "center",
							gap: 8,
							height: 40,
							padding: "0 14px",
							borderBottom: "1px solid #1c2129",
							background: "#12161c",
						}}
					>
						<span className="dot" style={{ background: "#3a424e" }} />
						<span className="dot" style={{ background: "#3a424e" }} />
						<span className="dot" style={{ background: "#3a424e" }} />
						<span className="small hide-phone" style={{ flex: 1, textAlign: "center" }}>
							checkout-flow — MaxHQ
						</span>
						<span className="chip mono" style={{ fontSize: 12, marginLeft: "auto" }}>
							<span
								style={{
									width: 46,
									height: 5,
									borderRadius: 3,
									background: "#262c36",
									display: "inline-block",
									overflow: "hidden",
								}}
							>
								<span
									style={{
										display: "block",
										width: "42%",
										height: "100%",
										background: "#4692f6",
									}}
								/>
							</span>
							{t("Claude weekly 42%")}
						</span>
					</div>
					<div style={{ display: "flex", minHeight: 560 }}>
						<div className="win-side">
							<div
								className="eyebrow"
								style={{ padding: "4px 10px 6px", fontSize: 11 }}
							>
								{t("Devices")}
							</div>
							{devices.map((row) => (
								<div
									key={row.name}
									className="side-row"
									style={row.indent ? { paddingLeft: 30 } : undefined}
								>
									<span className={row.dot} />
									{row.name}
									{row.note ? (
										<span className="small" style={{ marginLeft: "auto" }}>
											{row.note}
										</span>
									) : null}
								</div>
							))}
							<div
								className="eyebrow"
								style={{ padding: "18px 10px 6px", fontSize: 11 }}
							>
								{t("Agents")}
							</div>
							{agents.map((row) => (
								<div key={row.name} className={`side-row${row.sel ? " sel" : ""}`}>
									<span className={row.dot} />
									<span style={{ flex: 1 }}>{row.name}</span>
									<span className="small">{row.note}</span>
								</div>
							))}
						</div>
						<div
							style={{
								flex: 1,
								minWidth: 0,
								display: "flex",
								flexDirection: "column",
							}}
						>
							<div
								style={{
									display: "flex",
									alignItems: "center",
									gap: "4px 12px",
									padding: "14px 22px",
									borderBottom: "1px solid #1c2129",
									flexWrap: "wrap",
								}}
							>
								<span className="dot dot-busy" />
								<strong style={{ color: "#f3f6fa", fontWeight: 650 }}>
									checkout-flow
								</strong>
								<span className="small">Claude Code · devbox / web-1</span>
							</div>
							<div
								style={{
									flex: 1,
									padding: 22,
									display: "flex",
									flexDirection: "column",
									gap: 12,
								}}
							>
								<div
									style={{
										alignSelf: "flex-end",
										maxWidth: 520,
										background: "#1a1f27",
										border: "1px solid #222832",
										borderRadius: "14px 14px 4px 14px",
										padding: "10px 14px",
										fontSize: 15,
									}}
								>
									{t(
										"Add retry with backoff to the payment webhook, and cover it with tests."
									)}
								</div>
								<div style={{ fontSize: 15, color: "#c9d0da", maxWidth: 640 }}>
									{t(
										"I'll read the handler first, then add an exponential backoff around the provider call."
									)}
								</div>
								<div className="tool">
									<span style={{ color: "#8b94a3" }}>Read</span>
									src/webhooks/payment.ts
								</div>
								<div className="tool">
									<span style={{ color: "#8b94a3" }}>Edit</span>
									src/webhooks/payment.ts
									<span className="plus" style={{ marginLeft: "auto" }}>
										+38
									</span>
									<span className="minus">−6</span>
								</div>
								<div className="tool">
									<span style={{ color: "#8b94a3" }}>Write</span>
									src/webhooks/payment.test.ts
									<span className="plus" style={{ marginLeft: "auto" }}>
										+71
									</span>
								</div>
								<div
									style={{
										border: "1px solid rgb(70 146 246 / .45)",
										background: "rgb(70 146 246 / .08)",
										borderRadius: 14,
										padding: "14px 16px",
										display: "flex",
										flexDirection: "column",
										gap: 10,
										maxWidth: 640,
									}}
								>
									<div
										style={{
											display: "flex",
											alignItems: "center",
											gap: 10,
											fontSize: 15,
										}}
									>
										<span className="dot dot-ask" />
										<strong style={{ color: "#f3f6fa", fontWeight: 650 }}>
											{t("Claude Code wants to run a command")}
										</strong>
									</div>
									<div
										className="mono"
										style={{
											fontSize: 13.5,
											color: "#e8ecf2",
											background: "#0b0e12",
											borderRadius: 8,
											padding: "8px 12px",
											overflow: "hidden",
											textOverflow: "ellipsis",
										}}
									>
										pnpm test src/webhooks
									</div>
									{/* Part of the picture, so they're spans rather than buttons a reader could tab to. */}
									<div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
										<span className="btn btn-p" style={small}>
											{t("Allow once")}
										</span>
										<span className="btn btn-s" style={small}>
											{t("Always allow {{command}}", {
												command: "pnpm test",
											})}
										</span>
										<span className="btn btn-s" style={small}>
											{t("Deny")}
										</span>
									</div>
								</div>
								<div style={{ fontSize: 15, color: "#8b94a3" }}>
									{t("Waiting for you")}
									<span className="caret" />
								</div>
							</div>
							<div
								style={{
									margin: "0 22px 20px",
									border: "1px solid #2c333e",
									borderRadius: 14,
									background: "#14181f",
									padding: "12px 14px",
									display: "flex",
									alignItems: "center",
									gap: 10,
								}}
							>
								<span
									className="small"
									style={{
										flex: 1,
										minWidth: 0,
										overflow: "hidden",
										textOverflow: "ellipsis",
										whiteSpace: "nowrap",
									}}
								>
									{t("Message {{agent}}…", { agent: "checkout-flow" })}
								</span>
								<span className="chip mono" style={{ fontSize: 12 }}>
									Opus
								</span>
								<span className="chip mono" style={{ fontSize: 12 }}>
									Auto
								</span>
							</div>
						</div>
					</div>
				</m.div>
			</div>
		</section>
	);
};
