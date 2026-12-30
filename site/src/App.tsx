// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { domAnimation, LazyMotion, MotionConfig } from "motion/react";
import { useMemo } from "react";
import { Footer } from "./components/Footer";
import { Header } from "./components/Header";
import { I18nContext, translator, type Dict } from "./lib/i18n";
import { SiteContext } from "./lib/site";
import type { PageData } from "./model";
import { Coverage } from "./pages/Coverage";
import { Download } from "./pages/Download";
import { Downloads } from "./pages/Downloads";
import { Features } from "./pages/Features";
import { Home } from "./pages/Home";
import { HowItWorks } from "./pages/HowItWorks";
import { NotFound } from "./pages/NotFound";
import { Privacy } from "./pages/Privacy";
import { Quality } from "./pages/Quality";
import { Security } from "./pages/Security";

const Page = ({ page }: { page: PageData }) => {
	switch (page.route) {
		case "home":
			return <Home release={page.release} numbers={page.numbers} />;
		case "features":
			return <Features />;
		case "how":
			return <HowItWorks />;
		case "security":
			return <Security />;
		case "privacy":
			return <Privacy updated={page.updated} />;
		case "download":
			return <Download release={page.release} />;
		case "quality":
			return <Quality quality={page.quality} />;
		case "coverage":
			return <Coverage coverage={page.coverage} />;
		case "downloads":
			return <Downloads downloads={page.downloads} />;
		case "404":
			return <NotFound />;
	}
};

/**
 * The whole page. The server renders it from the same data and strings the
 * browser hydrates it with. Motion respects the reader's reduced-motion
 * setting everywhere, and loads only the animation features the page uses.
 */
export const App = ({ page, dict }: { page: PageData; dict: Dict }) => {
	const i18n = useMemo(() => ({ locale: page.locale, t: translator(dict) }), [page.locale, dict]);
	return (
		<I18nContext.Provider value={i18n}>
			<SiteContext.Provider value={page.site}>
				<MotionConfig reducedMotion="user">
					<LazyMotion features={domAnimation} strict>
						<a className="skip" href="#main">
							{i18n.t("Skip to content")}
						</a>
						<Header route={page.route} />
						<main id="main" tabIndex={-1} style={{ outline: "none" }}>
							<Page page={page} />
						</main>
						<Footer route={page.route} />
					</LazyMotion>
				</MotionConfig>
			</SiteContext.Provider>
		</I18nContext.Provider>
	);
};
