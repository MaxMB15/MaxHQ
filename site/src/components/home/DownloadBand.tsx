// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import type { Detected } from "../../lib/detect";
import { suggestedFile, type ReleaseView } from "../../lib/home";
import { useI18n } from "../../lib/i18n";
import { pathOf } from "../../lib/routes";
import { SYSTEM_NAMES } from "../DownloadSection";
import { ArrowIcon, DownloadIcon } from "../icons";

/**
 * The home page's short way to the app: the installer for the visitor's
 * system, and a link to every other download. A system without a file, the
 * iPhone among them, gets the download page instead.
 */
export const DownloadBand = ({
	release,
	detected,
}: {
	release: ReleaseView;
	detected: Detected | null;
}) => {
	const { locale, t } = useI18n();
	const page = pathOf("download", locale);
	const pick = suggestedFile(release, detected);
	const version = release.tag.replace(/^v/, "");
	const arch = pick?.file.arch
		? pick.system === "macos"
			? pick.file.arch === "arm64"
				? t("Apple silicon")
				: "Intel"
			: pick.file.arch
		: null;
	return (
		<section aria-labelledby="get-title" className="band">
			<div className="wrap band-row">
				<div
					style={{ display: "flex", flexDirection: "column", gap: 10, flex: "1 1 420px" }}
				>
					<span className="eyebrow">{t("Download")}</span>
					<h2
						id="get-title"
						className="h"
						style={{ fontSize: "clamp(28px, 3.4vw, 40px)", lineHeight: 1.08 }}
					>
						{t("Get MaxHQ")}
					</h2>
					<p style={{ margin: 0, color: "#b8c0cc" }}>
						{t(
							"Version {{version}}, released {{date}}. The app checks for updates itself, and installs maxd on the devices you add.",
							{ version, date: release.date }
						)}
					</p>
				</div>
				<div style={{ display: "flex", flexDirection: "column", gap: 10, minWidth: 0 }}>
					<div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
						{pick ? (
							<a
								className="btn btn-p"
								href={pick.file.url}
								aria-label={`${t("Download for {{os}}", { os: SYSTEM_NAMES[pick.system] })} · ${pick.file.name}`}
							>
								<DownloadIcon />
								{t("Download for {{os}}", { os: SYSTEM_NAMES[pick.system] })}
							</a>
						) : (
							<a className="btn btn-p" href={page}>
								{t("Get MaxHQ")}
							</a>
						)}
						<a className="btn btn-s" href={page}>
							{t("All downloads")}
							<ArrowIcon />
						</a>
					</div>
					{pick ? (
						<span className="mono small" style={{ overflowWrap: "anywhere" }}>
							{[arch, pick.file.name, pick.file.size].filter(Boolean).join(" · ")}
						</span>
					) : null}
				</div>
			</div>
		</section>
	);
};
