// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { useI18n } from "../lib/i18n";
import { pathOf, type Route } from "../lib/routes";
import { repoUrl, useSite } from "../lib/site";
import { Logo } from "./icons";
import { LanguageSwitcher } from "./LanguageSwitcher";

export const Header = ({ route }: { route: Route }) => {
	const { locale, t } = useI18n();
	const site = useSite();
	const home = pathOf("home", locale);
	const current = (page: Route) => (page === route ? "page" : undefined);
	return (
		<header className="site-header">
			<div className="wrap header-row">
				<a
					href={home}
					style={{
						display: "flex",
						alignItems: "center",
						gap: 10,
						minHeight: 44,
						textDecoration: "none",
						color: "#f3f6fa",
					}}
				>
					<Logo />
					<span
						style={{
							fontWeight: 760,
							fontStretch: "118%",
							fontSize: 19,
							letterSpacing: "-0.02em",
						}}
					>
						MaxHQ
					</span>
				</a>
				{route === "home" ? (
					<nav
						className="hide-narrow"
						aria-label={t("Sections")}
						style={{ display: "flex", gap: 24 }}
					>
						<a className="navlink" href="#features">
							{t("Features")}
						</a>
						<a className="navlink" href="#how">
							{t("How it works")}
						</a>
						<a className="navlink" href="#phone">
							{t("Phone")}
						</a>
						<a className="navlink" href={pathOf("quality", locale)}>
							{t("Quality")}
						</a>
						<a className="navlink" href={repoUrl(site)}>
							GitHub
						</a>
					</nav>
				) : (
					<nav aria-label={t("Pages")} style={{ display: "flex", gap: 20 }}>
						<a className="navlink" href={home}>
							{t("Home")}
						</a>
						<a
							className="navlink"
							href={pathOf("quality", locale)}
							aria-current={current("quality")}
						>
							{t("Quality")}
						</a>
						<a
							className="navlink"
							href={pathOf("downloads", locale)}
							aria-current={current("downloads")}
						>
							{t("Downloads")}
						</a>
					</nav>
				)}
				<LanguageSwitcher route={route} />
				<a
					className={`btn btn-p header-cta${route === "home" ? "" : " hide-phone"}`}
					href={route === "home" ? "#download" : `${home}#download`}
				>
					{t("Download")}
				</a>
			</div>
		</header>
	);
};
