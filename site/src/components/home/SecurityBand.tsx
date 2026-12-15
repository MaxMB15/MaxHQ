// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import type { ReactNode } from "react";
import { useI18n } from "../../lib/i18n";
import { pathOf } from "../../lib/routes";
import { ArrowIcon, CodeIcon, DirectIcon, KeyIcon, SignedIcon } from "../icons";
import { Reveal } from "../Reveal";

/** The home page's short case for trusting MaxHQ, in four points, with the way to the rest. */
export const SecurityBand = () => {
	const { locale, t } = useI18n();
	const points: { icon: ReactNode; title: string; body: string }[] = [
		{
			icon: <DirectIcon />,
			title: t("No middleman"),
			body: t(
				"No MaxHQ account and no relay server. The app talks to your devices directly."
			),
		},
		{
			icon: <KeyIcon />,
			title: t("Locked-down SSH keys"),
			body: t(
				"The key MaxHQ adds can only run maxd proxy, and you confirm any host key ssh doesn't know yet."
			),
		},
		{
			icon: <SignedIcon />,
			title: t("Signed updates"),
			body: t(
				"App and maxd updates are signed, and maxd checks the signature before it runs a new version."
			),
		},
		{
			icon: <CodeIcon />,
			title: t("Open source"),
			body: t(
				"MIT licensed. Read every line that runs on your machines, or build it yourself."
			),
		},
	];
	return (
		<section aria-labelledby="security-title" className="security-band">
			<div className="wrap security-row">
				<div className="security-head">
					<span className="eyebrow">{t("Security")}</span>
					<h2
						id="security-title"
						className="h"
						style={{ fontSize: "clamp(28px, 3.4vw, 40px)", lineHeight: 1.08 }}
					>
						{t("Your machines, your keys, your code.")}
					</h2>
					<a className="btn btn-s" href={pathOf("security", locale)}>
						{t("Read the security model")}
						<ArrowIcon />
					</a>
				</div>
				<Reveal className="security-points">
					{points.map((point) => (
						<div key={point.title} className="security-point">
							<span className="icon-tile">{point.icon}</span>
							<div>
								<h3 className="h">{point.title}</h3>
								<p>{point.body}</p>
							</div>
						</div>
					))}
				</Reveal>
			</div>
		</section>
	);
};
