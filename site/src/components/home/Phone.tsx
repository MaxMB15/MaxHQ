// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { useI18n } from "../../lib/i18n";
import { pathOf } from "../../lib/routes";
import { Reveal } from "../Reveal";
import { SectionHead } from "../SectionHead";

const note = {
	borderRadius: 20,
	padding: "12px 14px",
	display: "flex",
	flexDirection: "column",
	gap: 6,
} as const;
const noteHead = { display: "flex", alignItems: "center", gap: 10, fontSize: 12 } as const;
const answer = {
	flex: 1,
	textAlign: "center",
	padding: 7,
	borderRadius: 10,
	fontSize: 13,
	fontWeight: 650,
} as const;

export const Phone = () => {
	const { locale, t } = useI18n();
	return (
		<section id="phone" aria-labelledby="phone-title" style={{ padding: "112px 0" }}>
			<div
				className="wrap"
				style={{ display: "flex", gap: 64, alignItems: "center", flexWrap: "wrap" }}
			>
				<div
					style={{
						flex: "1 1 420px",
						display: "flex",
						flexDirection: "column",
						gap: 18,
						minWidth: 0,
					}}
				>
					<SectionHead
						id="phone-title"
						eyebrow={t("iPhone and Android")}
						title={t("Answer from the lock screen.")}
					>
						<p className="lede">
							{t(
								"Pair your phone with a QR code. It reaches your devices directly, over SSH or TLS pinned at pairing, and tells you when an agent asks for permission. Deny right from the notification, or open it to allow."
							)}
						</p>
					</SectionHead>
					<div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
						<span className="chip">{t("QR pairing")}</span>
						<span className="chip">{t("Pinned TLS")}</span>
						<span className="chip">{t("Your own push keys")}</span>
					</div>
					<a href={`${pathOf("how", locale)}#phones`} style={{ alignSelf: "flex-start" }}>
						{t("How phones reach your devices")}
					</a>
				</div>
				<Reveal style={{ flex: "0 1 320px", margin: "0 auto", maxWidth: "100%" }}>
					<div
						role="img"
						aria-label={t(
							"A phone's lock screen with a MaxHQ notification: checkout-flow needs you, with a Deny button."
						)}
						style={{
							width: 300,
							maxWidth: "100%",
							height: 610,
							borderRadius: 48,
							border: "10px solid #1a1f27",
							background: "#0b0e12",
							boxSizing: "border-box",
							padding: "70px 14px 14px",
							display: "flex",
							flexDirection: "column",
							gap: 10,
							boxShadow: "0 30px 90px rgb(0 0 0 / .5)",
							margin: "0 auto",
						}}
					>
						<div
							style={{
								textAlign: "center",
								color: "#e8ecf2",
								fontWeight: 300,
								fontSize: 64,
								lineHeight: 1,
								fontStretch: "100%",
								marginBottom: 26,
							}}
						>
							9:41
						</div>
						<div style={{ ...note, background: "rgb(36 41 50 / .92)" }}>
							<div className="small" style={noteHead}>
								<span
									style={{
										width: 18,
										height: 18,
										borderRadius: 5,
										background: "#14181f",
										border: "1px solid #2c333e",
										display: "inline-block",
									}}
								/>
								MaxHQ<span style={{ marginLeft: "auto" }}>{t("now")}</span>
							</div>
							<strong style={{ fontSize: 14, color: "#f3f6fa" }}>
								{t("{{agent}} needs you", { agent: "checkout-flow" })}
							</strong>
							<span style={{ fontSize: 13, color: "#c9d0da" }}>
								{t("Claude Code wants to run {{command}}", {
									command: "pnpm test src/webhooks",
								})}
							</span>
							{/* A permission push answers Deny alone: allowing opens the app. */}
							<div style={{ display: "flex", gap: 8, marginTop: 4 }}>
								<span
									style={{ ...answer, background: "#2c333e", color: "#e8ecf2" }}
								>
									{t("Deny")}
								</span>
							</div>
						</div>
						<div style={{ ...note, background: "rgb(36 41 50 / .7)", gap: 4 }}>
							<div className="small" style={noteHead}>
								MaxHQ<span style={{ marginLeft: "auto" }}>{t("4m ago")}</span>
							</div>
							<span style={{ fontSize: 13, color: "#c9d0da" }}>
								{t("{{agent}} finished on {{device}}", {
									agent: "release-notes",
									device: "devbox",
								})}
							</span>
						</div>
					</div>
				</Reveal>
			</div>
		</section>
	);
};
