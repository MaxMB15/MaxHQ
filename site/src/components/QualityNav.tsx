// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { useI18n } from "../lib/i18n";
import { pathOf, type QualityPage } from "../lib/routes";

/** The tab bar the Quality pages share: the overview, test coverage and download stats. */
export const QualityNav = ({ page }: { page: QualityPage }) => {
	const { locale, t } = useI18n();
	const tabs: { page: QualityPage; label: string }[] = [
		{ page: "quality", label: t("Overview") },
		{ page: "coverage", label: t("Test coverage") },
		{ page: "downloads", label: t("Download stats") },
	];
	return (
		<nav aria-label={t("Quality pages")} className="subnav">
			{tabs.map((tab) => (
				<a
					key={tab.page}
					href={pathOf(tab.page, locale)}
					aria-current={tab.page === page ? "page" : undefined}
				>
					{tab.label}
				</a>
			))}
		</nav>
	);
};
