// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { useI18n } from "../lib/i18n";
import { currentOf, pathOf, type Page, type Route } from "../lib/routes";
import { guideUrl, repoUrl, useSite } from "../lib/site";
import { Logo } from "./icons";
import { LanguageSwitcher } from "./LanguageSwitcher";
import { Menu } from "./Menu";

/**
 * The header every page shares. Wide screens show the pages and the
 * language menu in the bar; narrower ones fold them into the menu.
 */
export const Header = ({ route }: { route: Route }) => {
	const { locale, t } = useI18n();
	const site = useSite();
	const pages: { page: Page; label: string }[] = [
		{ page: "features", label: t("Features") },
		{ page: "how", label: t("How it works") },
		{ page: "security", label: t("Security") },
		{ page: "quality", label: t("Quality") },
	];
	return (
		<header className="site-header">
			<div className="wrap header-row">
				<a href={pathOf("home", locale)} className="brand">
					<Logo />
					<span>MaxHQ</span>
				</a>
				<nav aria-label={t("Main")} className="nav-wide">
					{pages.map(({ page, label }) => (
						<a
							key={page}
							className="navlink"
							href={pathOf(page, locale)}
							aria-current={currentOf(route, page)}
						>
							{label}
						</a>
					))}
					<a className="navlink" href={guideUrl(site)}>
						{t("Docs")}
					</a>
					<a className="navlink" href={repoUrl(site)}>
						GitHub
					</a>
				</nav>
				<div className="header-end">
					<div className="nav-wide">
						<LanguageSwitcher route={route} />
					</div>
					<a
						className="btn btn-p header-cta"
						href={pathOf("download", locale)}
						aria-current={currentOf(route, "download")}
					>
						{t("Download")}
					</a>
					<Menu route={route} />
				</div>
			</div>
		</header>
	);
};
