// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import type { ReactNode } from "react";
import { Command } from "../components/Command";
import { DownloadSection } from "../components/DownloadSection";
import { PageHead } from "../components/PageHead";
import { SectionHead } from "../components/SectionHead";
import { useDetected } from "../lib/detect";
import type { FileView, ReleaseView } from "../lib/home";
import { useI18n } from "../lib/i18n";
import { pathOf } from "../lib/routes";
import { buildUrl, guideUrl, releasesUrl, useSite } from "../lib/site";

const SECTION = "clamp(26px, 3vw, 36px)";

/** A system and what it needs, as one row of a requirements card. */
const Need = ({ name, children }: { name: string; children: ReactNode }) => (
	<div className="need">
		<dt>{name}</dt>
		<dd>{children}</dd>
	</div>
);

const NeedCard = ({ title, children }: { title: string; children: ReactNode }) => (
	<div
		className="card"
		style={{ padding: 24, display: "flex", flexDirection: "column", gap: 12 }}
	>
		<h3 className="h" style={{ fontSize: 19, fontStretch: "108%" }}>
			{title}
		</h3>
		<dl className="needs">{children}</dl>
	</div>
);

const isMacPackage = (file: FileView): boolean => file.name.endsWith(".pkg");

/** Which system and processor a maxd build is for, from its file's name. */
const daemonLabel = (file: FileView): string => {
	if (isMacPackage(file)) return `macOS · ${file.arch === "arm64" ? "Apple silicon" : "Intel"}`;
	return `${file.name.includes("windows") ? "Windows" : "Linux"} · ${file.arch ?? ""}`;
};

/** Every download for every system, what each needs, and how to check a file. */
export const Download = ({ release }: { release: ReleaseView }) => {
	const { locale, t } = useI18n();
	const site = useSite();
	const detected = useDetected();
	const version = release.tag.replace(/^v/, "");
	return (
		<div className="wrap page" style={{ gap: 72 }}>
			<div style={{ display: "flex", flexDirection: "column", gap: 32 }}>
				<PageHead eyebrow={t("Download")} title={t("Get MaxHQ")}>
					<p className="lede">
						{t(
							"Version {{version}}, released {{date}}. The app checks for updates itself, and installs maxd on the devices you add.",
							{ version, date: release.date }
						)}
					</p>
				</PageHead>
				<DownloadSection release={release} detected={detected} />
			</div>

			{release.daemons.length ? (
				<section aria-labelledby="maxd-title" className="stack">
					<SectionHead
						id="maxd-title"
						eyebrow="maxd"
						title={t("maxd on its own")}
						size={SECTION}
					>
						<p className="lede">
							{t(
								"The app copies maxd to the Linux machines, Macs and Windows PCs you add, so you only need these to set one up by hand."
							)}
							{release.daemons.some(isMacPackage)
								? ` ${t(
										"On a Mac without the app, open the .pkg. It installs maxd for you alone, needs no admin password, and says how to add that Mac."
									)}`
								: null}
						</p>
					</SectionHead>
					<ul className="card file-list">
						{release.daemons.map((file) => (
							<li key={file.name}>
								<strong>{daemonLabel(file)}</strong>
								<span className="mono small" style={{ overflowWrap: "anywhere" }}>
									<a href={file.url}>{file.name}</a> · {file.size}
								</span>
							</li>
						))}
					</ul>
				</section>
			) : null}

			<section aria-labelledby="needs-title" className="stack">
				<SectionHead
					id="needs-title"
					eyebrow={t("Requirements")}
					title={t("What each part needs")}
					size={SECTION}
				/>
				<div className="grid-cards">
					<NeedCard title={t("The desktop app")}>
						<Need name="macOS">
							{t("macOS 15 or later, on Apple silicon or Intel.")}
						</Need>
						<Need name="Windows">{t("Windows 10 or later, on x64 or Arm64.")}</Need>
						<Need name="Linux">
							{t("x64 or arm64, with the glibc of Ubuntu 22.04 or newer.")}
						</Need>
					</NeedCard>
					<NeedCard title={t("Devices you add")}>
						<Need name="Linux">
							{t(
								"x86_64 or arm64 with a systemd user session. maxd runs as a systemd user service."
							)}
						</Need>
						<Need name="macOS">
							{t(
								"macOS 15 or later, with Remote Login on. maxd starts after you log in, or with the Mac."
							)}
						</Need>
						<Need name="Windows">
							{t(
								"The OpenSSH Server that comes with Windows. maxd runs as a task that starts when you sign in."
							)}
						</Need>
						<Need name="WSL">{t("WSL 2, with systemd turned on.")}</Need>
						<Need name={t("Containers")}>{t("Incus on the Linux host.")}</Need>
					</NeedCard>
					<NeedCard title={t("Agents and phones")}>
						<Need name={t("Agents")}>
							{t(
								"The agent CLIs you want, signed in on each device. A device's page in the app can install and update them."
							)}
						</Need>
						<Need name="iPhone">{t("An invite-only TestFlight beta.")}</Need>
						<Need name="Android">
							{t(
								"Android 7.0 or later. No release carries the APK yet: build it from source."
							)}
						</Need>
					</NeedCard>
				</div>
				<p className="small" style={{ margin: 0 }}>
					{t("Tailscale is optional. Everything works over plain SSH.")}{" "}
					<a href={guideUrl(site, "devices")}>{t("Devices in the guide")}</a>
				</p>
			</section>

			<section id="verify" aria-labelledby="verify-title" className="stack">
				<SectionHead
					id="verify-title"
					eyebrow={t("Verify")}
					title={t("Check a download")}
					size={SECTION}
				>
					<p className="lede">
						{t(
							"SHA256SUMS lists a checksum for every file in a release. Save it next to your download and run the line for your system in that folder."
						)}
					</p>
				</SectionHead>
				<div
					className="card"
					style={{ padding: 24, display: "flex", flexDirection: "column", gap: 12 }}
				>
					<Command label="macOS">shasum -a 256 -c SHA256SUMS --ignore-missing</Command>
					<Command label="Linux">sha256sum -c SHA256SUMS --ignore-missing</Command>
					<Command label="Windows · PowerShell">
						Get-FileHash .\MaxHQ_x64-setup.exe -Algorithm SHA256
					</Command>
					<p className="small" style={{ margin: 0 }}>
						{t(
							"On Windows, compare the hash it prints with the file's line in SHA256SUMS."
						)}{" "}
						{release.checksums ? (
							<a href={release.checksums.url}>SHA256SUMS</a>
						) : (
							<a href={releasesUrl(site)}>{t("All releases")}</a>
						)}
					</p>
				</div>
				<p style={{ margin: 0, color: "#b8c0cc", maxWidth: 720 }}>
					{t(
						"App and maxd updates are signed, and maxd checks the signature before it runs a new version."
					)}{" "}
					<a href={pathOf("how", locale) + "#trust"}>
						{t("How MaxHQ keeps your machines safe")}
					</a>
				</p>
			</section>

			<section aria-labelledby="source-title" className="card source-card">
				<div
					style={{ display: "flex", flexDirection: "column", gap: 6, flex: "1 1 420px" }}
				>
					<h2
						id="source-title"
						className="h"
						style={{ fontSize: 24, fontStretch: "110%" }}
					>
						{t("Build from source")}
					</h2>
					<p style={{ margin: 0, color: "#b8c0cc" }}>
						{t(
							"MaxHQ is MIT licensed. The README lists what each system needs to build the app, maxd and the phone apps."
						)}
					</p>
				</div>
				<a className="btn btn-s" href={buildUrl(site)}>
					{t("Build steps on GitHub")}
				</a>
			</section>
		</div>
	);
};
