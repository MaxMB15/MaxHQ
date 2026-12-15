// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { SYSTEM_NAMES } from "../components/DownloadSection";
import { AppWindow } from "../components/home/AppWindow";
import { DownloadBand } from "../components/home/DownloadBand";
import { Features, VendorStrip } from "../components/home/Features";
import { Hero } from "../components/home/Hero";
import { Numbers } from "../components/home/Numbers";
import { Phone } from "../components/home/Phone";
import { SecurityBand } from "../components/home/SecurityBand";
import { useDetected } from "../lib/detect";
import type { Numbers as Figures, ReleaseView } from "../lib/home";
import { useI18n } from "../lib/i18n";

export const Home = ({ release, numbers }: { release: ReleaseView; numbers: Figures }) => {
	const { t } = useI18n();
	const detected = useDetected();
	const system = detected?.system ?? "macos";
	const ready = system !== "iphone" && release.files[system].length > 0;
	const cta = ready ? t("Download for {{os}}", { os: SYSTEM_NAMES[system] }) : t("Get MaxHQ");

	return (
		<>
			<Hero cta={cta} />
			<AppWindow />
			<VendorStrip />
			<Features />
			<Phone />
			<SecurityBand />
			<DownloadBand release={release} detected={detected} />
			<Numbers numbers={numbers} />
		</>
	);
};
