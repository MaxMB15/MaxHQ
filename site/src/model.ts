// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import type { SiteData } from "./lib/data";
import { coverageModel, type CoverageModel } from "./lib/coverage";
import { formatFor } from "./lib/format";
import { numbers, releaseView, type Numbers, type ReleaseView } from "./lib/home";
import type { Translate } from "./lib/i18n";
import { qualityModel, type QualityModel } from "./lib/quality";
import type { Release } from "./lib/release";
import type { Locale, Route } from "./lib/routes";
import type { Site } from "./lib/site";
import { downloadsModel, type DownloadsModel } from "./lib/stats";

/** When the privacy page last changed. Change it with that page's text. */
const PRIVACY_UPDATED = "2026-12-30";

/**
 * Everything a page shows, with every number already formatted. The build
 * puts it in the page as JSON, and the browser hydrates from the same object,
 * so the two can't disagree.
 */
type Common = { locale: Locale; version: string; site: Site };

export type PageData =
	| (Common & { route: "home"; release: ReleaseView; numbers: Numbers })
	| (Common & { route: "features" })
	| (Common & { route: "how" })
	| (Common & { route: "security" })
	| (Common & { route: "privacy"; updated: string })
	| (Common & { route: "download"; release: ReleaseView })
	| (Common & { route: "quality"; quality: QualityModel })
	| (Common & { route: "coverage"; coverage: CoverageModel })
	| (Common & { route: "downloads"; downloads: DownloadsModel })
	| (Common & { route: "404" });

/**
 * What the build reads before it renders: the latest release, the site data,
 * where the site lives and, when the build can look, which coverage reports
 * the site data holds.
 */
export type Inputs = {
	release: Release;
	data: SiteData;
	site: Site;
	hasReport?: (path: string) => boolean;
};

export const buildPage = (
	route: Route,
	locale: Locale,
	{ release, data, site, hasReport }: Inputs,
	t: Translate
): PageData => {
	const fmt = formatFor(locale);
	const common = { locale, version: release.tag, site };
	switch (route) {
		case "home":
			return {
				...common,
				route,
				release: releaseView(release, fmt),
				numbers: numbers(data.qualityLatest, data.downloadsLatest, fmt),
			};
		case "features":
		case "how":
		case "security":
			return { ...common, route };
		case "privacy":
			return { ...common, route, updated: fmt.date(PRIVACY_UPDATED) };
		case "download":
			return { ...common, route, release: releaseView(release, fmt) };
		case "quality":
			return {
				...common,
				route,
				quality: qualityModel(
					data.qualityLatest,
					data.qualityHistory,
					site,
					t,
					fmt,
					hasReport
				),
			};
		case "coverage":
			return {
				...common,
				route,
				coverage: coverageModel(data, site, t, fmt, hasReport),
			};
		case "downloads":
			return {
				...common,
				route,
				downloads: downloadsModel(data.downloadsLatest, data.downloadsHistory, t, fmt),
			};
		case "404":
			return { ...common, route };
	}
};
