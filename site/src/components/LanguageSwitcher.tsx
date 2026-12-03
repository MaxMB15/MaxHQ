// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { useEffect, useRef } from "react";
import { useI18n } from "../lib/i18n";
import { LANGUAGE_NAMES, LOCALES, pathOf, type Route } from "../lib/routes";
import { GlobeIcon } from "./icons";

/**
 * Links to the same page in each language. A details element opens it, so it
 * works before the script loads; the script only closes it on a click outside
 * or Escape.
 */
export const LanguageSwitcher = ({ route, up = false }: { route: Route; up?: boolean }) => {
	const { locale, t } = useI18n();
	const ref = useRef<HTMLDetailsElement>(null);
	// The 404 page has no copy per language, so its links go to each home page.
	const page = route === "404" ? "home" : route;

	useEffect(() => {
		const details = ref.current;
		if (!details) return;
		const close = (event: Event) => {
			if (!details.open) return;
			if (event instanceof KeyboardEvent) {
				if (event.key !== "Escape") return;
				details.open = false;
				details.querySelector("summary")?.focus();
			} else if (!details.contains(event.target as Node)) details.open = false;
		};
		document.addEventListener("click", close);
		document.addEventListener("keydown", close);
		return () => {
			document.removeEventListener("click", close);
			document.removeEventListener("keydown", close);
		};
	}, []);

	return (
		<details ref={ref} className={`lang relative${up ? " lang-up" : ""}`}>
			<summary aria-label={t("Language: {{language}}", { language: LANGUAGE_NAMES[locale] })}>
				<GlobeIcon />
				<span className="mono" style={{ fontSize: 13 }} aria-hidden="true">
					{locale.toUpperCase()}
				</span>
			</summary>
			<div className="lang-menu">
				{LOCALES.map((other) => (
					<a
						key={other}
						href={pathOf(page, other)}
						hrefLang={other}
						lang={other}
						aria-current={other === locale ? "true" : undefined}
					>
						{LANGUAGE_NAMES[other]}
					</a>
				))}
			</div>
		</details>
	);
};
