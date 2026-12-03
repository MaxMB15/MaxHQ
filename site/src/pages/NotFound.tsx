// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { useI18n } from "../lib/i18n";
import { pathOf } from "../lib/routes";

/** What GitHub Pages serves for a path the site doesn't have. */
export const NotFound = () => {
	const { locale, t } = useI18n();
	return (
		<div
			className="wrap"
			style={{
				display: "flex",
				flexDirection: "column",
				gap: 16,
				padding: "120px 24px 160px",
				alignItems: "flex-start",
			}}
		>
			<span className="eyebrow">404</span>
			<h1 className="h" style={{ fontSize: "clamp(34px, 4.4vw, 52px)", lineHeight: 1.04 }}>
				{t("Page not found")}
			</h1>
			<p className="lede">{t("The link may be old, or the page has moved.")}</p>
			<div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginTop: 8 }}>
				<a className="btn btn-p" href={pathOf("home", locale)}>
					{t("Go to the home page")}
				</a>
				<a className="btn btn-s" href={`${pathOf("home", locale)}#download`}>
					{t("Download")}
				</a>
			</div>
		</div>
	);
};
