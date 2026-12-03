// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { useEffect, useState } from "react";
import { AppWindow } from "../components/home/AppWindow";
import { DownloadSection, SYSTEM_NAMES } from "../components/home/DownloadSection";
import { Features, VendorStrip } from "../components/home/Features";
import { Hero } from "../components/home/Hero";
import { Numbers } from "../components/home/Numbers";
import { Phone } from "../components/home/Phone";
import { Topology } from "../components/home/Topology";
import { Trust } from "../components/home/Trust";
import { detect, type Detected } from "../lib/detect";
import type { Numbers as Figures, ReleaseView } from "../lib/home";
import { useI18n } from "../lib/i18n";

export const Home = ({ release, numbers }: { release: ReleaseView; numbers: Figures }) => {
	const { t } = useI18n();
	// Null on the server and on the first render in the browser, so the two
	// match; the visitor's system arrives in an effect.
	const [detected, setDetected] = useState<Detected | null>(null);
	useEffect(() => {
		let live = true;
		void detect(navigator).then((found) => {
			if (live) setDetected(found);
		});
		return () => {
			live = false;
		};
	}, []);

	const system = detected?.system ?? "macos";
	const ready = system !== "iphone" && release.files[system].length > 0;
	const cta = ready ? t("Download for {{os}}", { os: SYSTEM_NAMES[system] }) : t("Get MaxHQ");

	return (
		<>
			<Hero cta={cta} />
			<AppWindow />
			<VendorStrip />
			<Features />
			<Topology />
			<Phone />
			<Trust />
			<DownloadSection release={release} detected={detected} />
			<Numbers numbers={numbers} />
		</>
	);
};
