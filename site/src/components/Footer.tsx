// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { useI18n } from "../lib/i18n";
import { assetPath, pathOf, type Route } from "../lib/routes";
import { releasesUrl, repoUrl, useSite } from "../lib/site";
import { LanguageSwitcher } from "./LanguageSwitcher";

export const Footer = ({ route }: { route: Route }) => {
	const { locale, t } = useI18n();
	const site = useSite();
	const repo = repoUrl(site);
	return (
		<footer style={{ padding: "48px 0 64px", borderTop: "1px solid #1c2129" }}>
			<div
				className="wrap"
				style={{
					display: "flex",
					gap: "16px 24px",
					alignItems: "center",
					flexWrap: "wrap",
				}}
			>
				<span style={{ fontWeight: 760, fontStretch: "118%", color: "#f3f6fa" }}>
					MaxHQ
				</span>
				<span className="small">
					{t("MIT licensed · open source")} ·{" "}
					<a href={assetPath("licenses/fonts.txt")}>{t("Font licenses")}</a>
				</span>
				<div style={{ flex: 1 }} />
				<nav aria-label={t("Footer")} className="footer-nav">
					<a href={repo}>GitHub</a>
					<a href={releasesUrl(site)}>{t("Releases")}</a>
					<a href={`${repo}/tree/main/guide`}>{t("Guide")}</a>
					<a href={`${repo}/security/policy`}>{t("Security")}</a>
					<a href={pathOf("quality", locale)}>{t("Code quality")}</a>
					<a href={pathOf("downloads", locale)}>{t("Download stats")}</a>
				</nav>
				<LanguageSwitcher route={route} up />
			</div>
		</footer>
	);
};
