// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { useI18n } from "../../lib/i18n";
import { Reveal } from "../Reveal";
import { SectionHead } from "./SectionHead";

export const Topology = () => {
	const { t } = useI18n();
	const links = [
		{
			via: t("local socket"),
			to: t("maxd on this computer"),
			then: t("starts Claude Code, Codex, Cursor and ACP agents"),
		},
		{
			via: "SSH",
			to: t("maxd on a Linux host"),
			then: t("and a guest maxd in each Incus container"),
		},
		{
			via: "wsl.exe",
			to: t("maxd in a WSL distribution"),
			then: t("each distribution is a device of its own"),
		},
		{
			via: t("SSH or TLS"),
			to: t("Phone app"),
			then: t("talks to the same maxd on each device"),
		},
	];
	return (
		<section
			id="how"
			aria-labelledby="how-title"
			style={{
				padding: "96px 0",
				background: "#0b0e12",
				borderTop: "1px solid #1c2129",
				borderBottom: "1px solid #1c2129",
			}}
		>
			<div className="wrap" style={{ display: "flex", flexDirection: "column", gap: 48 }}>
				<SectionHead
					id="how-title"
					eyebrow={t("How it fits together")}
					title={t("One small daemon on every device. Your SSH in between.")}
				>
					<p className="lede">
						{t(
							"A daemon called maxd starts the agent CLIs and keeps them running. The app reaches each maxd through your own ssh, so your config, keys and jump hosts apply. There's no MaxHQ server in the middle."
						)}
					</p>
				</SectionHead>
				<Reveal
					style={{ display: "flex", gap: 24, flexWrap: "wrap", alignItems: "stretch" }}
				>
					<div
						className="card"
						style={{
							flex: "1 1 220px",
							padding: 24,
							display: "flex",
							flexDirection: "column",
							justifyContent: "center",
							gap: 10,
							borderColor: "rgb(70 146 246 / .5)",
						}}
					>
						<span className="eyebrow" style={{ color: "#7fb4ff" }}>
							{t("Your computer")}
						</span>
						<strong className="h" style={{ fontSize: 26 }}>
							{t("MaxHQ app")}
						</strong>
						<span className="small">macOS · Windows · Linux</span>
					</div>
					<ul
						style={{
							flex: "3 1 620px",
							display: "flex",
							flexDirection: "column",
							gap: 14,
							margin: 0,
							padding: 0,
							listStyle: "none",
							minWidth: 0,
						}}
					>
						{links.map((link) => (
							<li
								key={link.to}
								style={{
									display: "flex",
									alignItems: "center",
									gap: 14,
									flexWrap: "wrap",
								}}
							>
								<span className="mono small" style={{ width: 118 }}>
									{link.via}
								</span>
								<span className="flow" aria-hidden="true" />
								<div
									className="card"
									style={{
										flex: "0 1 380px",
										padding: "14px 18px",
										borderRadius: 14,
										display: "flex",
										flexDirection: "column",
										gap: 2,
									}}
								>
									<strong style={{ color: "#f3f6fa", fontWeight: 650 }}>
										{link.to}
									</strong>
									<span className="small">{link.then}</span>
								</div>
							</li>
						))}
					</ul>
				</Reveal>
			</div>
		</section>
	);
};
