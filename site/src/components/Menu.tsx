// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { useEffect, useRef } from "react";
import { useI18n } from "../lib/i18n";
import { LANGUAGE_NAMES, LOCALES, pathOf, type Page, type Route } from "../lib/routes";
import { guideUrl, repoUrl, useSite } from "../lib/site";
import { MenuIcon } from "./icons";

/** The width under which the header folds its links into the menu. Matches styles.css. */
const NARROW = "(max-width: 980px)";

/**
 * Every page, the languages and Download, behind one button on narrow
 * screens. A details element opens it, so it works before the script loads.
 * The script closes it on Escape, a click outside, a link followed, a page
 * the browser brings back from its cache, and a window grown wide. It holds
 * focus nowhere: Tab moves on through the page as usual.
 */
export const Menu = ({ route }: { route: Route }) => {
	const { locale, t } = useI18n();
	const site = useSite();
	const ref = useRef<HTMLDetailsElement>(null);
	// The 404 page has no copy per language, so its links go to each home page.
	const here = route === "404" ? "home" : route;

	useEffect(() => {
		const details = ref.current;
		if (!details) return;
		const close = () => {
			details.open = false;
		};
		const onKey = (event: KeyboardEvent) => {
			if (event.key !== "Escape" || !details.open) return;
			close();
			details.querySelector("summary")?.focus();
		};
		const onClick = (event: MouseEvent) => {
			if (!details.open) return;
			const target = event.target as Element;
			if (!details.contains(target) || target.closest(".menu-panel a")) close();
		};
		const wide = window.matchMedia(NARROW);
		const onWide = () => {
			if (!wide.matches) close();
		};
		document.addEventListener("keydown", onKey);
		document.addEventListener("click", onClick);
		window.addEventListener("pageshow", close);
		wide.addEventListener("change", onWide);
		return () => {
			document.removeEventListener("keydown", onKey);
			document.removeEventListener("click", onClick);
			window.removeEventListener("pageshow", close);
			wide.removeEventListener("change", onWide);
		};
	}, []);

	// The menu lists each Quality page, so only the page itself is marked.
	const link = (page: Page, label: string) => (
		<a href={pathOf(page, locale)} aria-current={route === page ? "page" : undefined}>
			{label}
		</a>
	);

	return (
		<details ref={ref} className="menu">
			<summary aria-label={t("Menu")}>
				<MenuIcon />
			</summary>
			<div className="menu-panel">
				<nav aria-label={t("All pages")}>
					<ul className="menu-list">
						<li>{link("home", t("Home"))}</li>
						<li>{link("features", t("Features"))}</li>
						<li>{link("how", t("How it works"))}</li>
						<li>{link("security", t("Security"))}</li>
						<li>{link("privacy", t("Privacy"))}</li>
						<li>{link("download", t("Download"))}</li>
						<li>
							<span className="menu-group" id="menu-quality">
								{t("Quality")}
							</span>
							<ul aria-labelledby="menu-quality">
								<li>{link("quality", t("Overview"))}</li>
								<li>{link("coverage", t("Test coverage"))}</li>
								<li>{link("downloads", t("Download stats"))}</li>
							</ul>
						</li>
						<li>
							<a href={guideUrl(site)}>{t("Docs")}</a>
						</li>
						<li>
							<a href={repoUrl(site)}>GitHub</a>
						</li>
					</ul>
				</nav>
				<div className="menu-langs" role="group" aria-label={t("Language")}>
					{LOCALES.map((other) => (
						<a
							key={other}
							href={pathOf(here, other)}
							hrefLang={other}
							lang={other}
							aria-current={other === locale ? "true" : undefined}
						>
							{LANGUAGE_NAMES[other]}
						</a>
					))}
				</div>
				<a className="btn btn-p" href={pathOf("download", locale)}>
					{t("Download")}
				</a>
			</div>
		</details>
	);
};
