// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { useI18n } from "../../lib/i18n";
import { Reveal } from "../Reveal";
import { SectionHead } from "./SectionHead";

export const Trust = () => {
	const { t } = useI18n();
	const points = [
		{
			title: t("Open source"),
			body: t(
				"MIT licensed. Read every line that runs on your machines, or build it yourself."
			),
		},
		{
			title: t("Locked-down SSH keys"),
			body: t(
				"The key MaxHQ adds can only run maxd proxy, and the app checks each host key with you first."
			),
		},
		{
			title: t("Signed updates"),
			body: t(
				"App and maxd updates are signed, and maxd checks the signature before it runs a new version."
			),
		},
		{
			title: t("No middleman"),
			body: t(
				"No MaxHQ account and no relay server. The app talks to your devices directly."
			),
		},
	];
	return (
		<section
			aria-labelledby="trust-title"
			style={{
				padding: "96px 0",
				background: "#0b0e12",
				borderTop: "1px solid #1c2129",
				borderBottom: "1px solid #1c2129",
			}}
		>
			<div className="wrap" style={{ display: "flex", flexDirection: "column", gap: 40 }}>
				<SectionHead
					id="trust-title"
					eyebrow={t("Trust")}
					title={t("Your machines, your keys, your code.")}
				/>
				<Reveal
					style={{
						display: "grid",
						gridTemplateColumns: "repeat(auto-fit, minmax(min(240px, 100%), 1fr))",
						gap: 16,
					}}
				>
					{points.map((p) => (
						<div
							key={p.title}
							className="card"
							style={{
								padding: 24,
								display: "flex",
								flexDirection: "column",
								gap: 10,
							}}
						>
							<h3 className="h" style={{ fontSize: 19, fontStretch: "108%" }}>
								{p.title}
							</h3>
							<p style={{ margin: 0, color: "#b8c0cc", fontSize: 15.5 }}>{p.body}</p>
						</div>
					))}
				</Reveal>
			</div>
		</section>
	);
};
