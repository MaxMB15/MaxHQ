// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { useI18n } from "../lib/i18n";
import { assetPath, pathOf, type Route } from "../lib/routes";
import { fileUrl, guideUrl, releasesUrl, securityUrl, useSite } from "../lib/site";
import { Logo } from "./icons";
import { LanguageSwitcher } from "./LanguageSwitcher";

type Column = { id: string; title: string; links: { href: string; label: string }[] };

/** The site map every page ends with: the site's pages, and the repository's docs. */
export const Footer = ({ route }: { route: Route }) => {
	const { locale, t } = useI18n();
	const site = useSite();
	const columns: Column[] = [
		{
			id: "footer-product",
			title: t("Product"),
			links: [
				{ href: pathOf("features", locale), label: t("Features") },
				{ href: pathOf("how", locale), label: t("How it works") },
				{ href: pathOf("security", locale), label: t("Security") },
				{ href: pathOf("download", locale), label: t("Download") },
				{ href: releasesUrl(site), label: t("Releases on GitHub") },
			],
		},
		{
			id: "footer-quality",
			title: t("Quality"),
			links: [
				{ href: pathOf("quality", locale), label: t("Overview") },
				{ href: pathOf("coverage", locale), label: t("Test coverage") },
				{ href: pathOf("downloads", locale), label: t("Download stats") },
			],
		},
		{
			id: "footer-resources",
			title: t("Resources"),
			links: [
				{ href: guideUrl(site), label: t("Guide") },
				{ href: guideUrl(site, "getting-started"), label: t("Getting started") },
				{ href: fileUrl(site, "CONTRIBUTING.md"), label: t("Contributing") },
				{ href: securityUrl(site), label: t("Security policy") },
				{ href: pathOf("privacy", locale), label: t("Privacy") },
				{ href: fileUrl(site, "LICENSE"), label: t("License") },
			],
		},
	];
	return (
		<footer className="site-footer">
			<div className="wrap footer-grid">
				<div className="footer-brand">
					<a href={pathOf("home", locale)} className="brand">
						<Logo size={26} />
						<span>MaxHQ</span>
					</a>
					<p className="small" style={{ margin: 0 }}>
						{t("Any agent. Any machine. One window.")}
					</p>
				</div>
				<nav aria-label={t("Site map")} className="footer-map">
					{columns.map((column) => (
						<div key={column.id}>
							<h2 id={column.id} className="footer-h">
								{column.title}
							</h2>
							<ul aria-labelledby={column.id}>
								{column.links.map((link) => (
									<li key={link.href}>
										<a href={link.href}>{link.label}</a>
									</li>
								))}
							</ul>
						</div>
					))}
				</nav>
			</div>
			<div className="wrap footer-base">
				<span className="small">
					{t("MIT licensed · open source")} ·{" "}
					<a href={assetPath("licenses/fonts.txt")}>{t("Font licenses")}</a>
				</span>
				<LanguageSwitcher route={route} up />
			</div>
		</footer>
	);
};
