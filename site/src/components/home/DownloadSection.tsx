// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { Detected } from "../../lib/detect";
import { SYSTEMS, type Arch, type FileKind, type System } from "../../lib/files";
import type { FileView, ReleaseView } from "../../lib/home";
import { useI18n, type Translate } from "../../lib/i18n";
import { releasesUrl, repoUrl, useSite } from "../../lib/site";
import { SectionHead } from "./SectionHead";

export const SYSTEM_NAMES: Record<System, string> = {
	macos: "macOS",
	windows: "Windows",
	linux: "Linux",
	iphone: "iPhone",
	android: "Android",
};

const CHECK_COMMAND = "shasum -a 256 -c SHA256SUMS --ignore-missing";

const filesOf = (release: ReleaseView, system: System): FileView[] =>
	system === "iphone" ? [] : release.files[system];

/**
 * The architecture to put first on a system's panel: the visitor's own when
 * the browser told us, else the one most people on that system have.
 */
const suggestedArch = (system: System, detected: Detected | null): Arch =>
	detected?.system === system && detected.arch
		? detected.arch
		: system === "macos"
			? "arm64"
			: "x64";

/** Whether the browser said enough to call a file the visitor's own. */
const isYours = (system: System, arch: Arch | null, detected: Detected | null): boolean =>
	detected?.system === system &&
	(system === "android" || (arch !== null && detected.arch === arch));

const yoursLabel = (system: System, t: Translate): string =>
	system === "macos" ? t("Your Mac") : system === "android" ? t("Your phone") : t("Your PC");

const KIND_LABELS: Record<FileKind, string> = {
	dmg: ".dmg",
	setup: ".exe",
	msi: ".msi",
	appimage: "AppImage",
	deb: ".deb",
	rpm: ".rpm",
	apk: ".apk",
};

const Card = ({ children, soon = false }: { children: ReactNode; soon?: boolean }) => (
	<div
		className={`card${soon ? " soon" : ""}`}
		style={{ padding: 24, display: "flex", flexDirection: "column", gap: 14, maxWidth: 820 }}
	>
		{children}
	</div>
);

const CardHead = ({ title, note, chip }: { title: string; note?: string; chip?: string }) => (
	<div style={{ display: "flex", alignItems: "center", gap: "6px 12px", flexWrap: "wrap" }}>
		<h3 className="h" style={{ fontSize: 22, fontStretch: "108%" }}>
			{title}
		</h3>
		{note ? <span className="small">{note}</span> : null}
		{chip ? (
			<span className="chip" style={{ marginLeft: "auto" }}>
				{chip}
			</span>
		) : null}
	</div>
);

/** SHA256SUMS and the releases page, under each system's files. */
const ReleaseLinks = ({ release }: { release: ReleaseView }) => {
	const { t } = useI18n();
	const site = useSite();
	return (
		<>
			{release.checksums ? (
				<>
					<a href={release.checksums.url}>SHA256SUMS</a>
					{" · "}
				</>
			) : null}
			<a href={releasesUrl(site)}>{t("All releases")}</a>
		</>
	);
};

/** One file to download, as a row: what it is, its name and size, and the button. */
const FileRow = ({
	title,
	file,
	primary,
	yours,
	button,
}: {
	title: string;
	file: FileView;
	primary: boolean;
	yours: string | null;
	button: string;
}) => (
	<div className={`file${primary ? " suggested" : ""}`}>
		<div style={{ flex: 1, minWidth: 180, display: "flex", flexDirection: "column" }}>
			<strong style={{ fontWeight: 650, color: "#f3f6fa" }}>{title}</strong>
			<span className="mono small" style={{ overflowWrap: "anywhere" }}>
				{file.name} · {file.size}
			</span>
		</div>
		{yours ? <span className="chip chip-you">{yours}</span> : null}
		<a
			className={`btn btn-sm ${primary ? "btn-p" : "btn-s"}`}
			href={file.url}
			aria-label={`${button} ${file.name}`}
		>
			{button}
		</a>
	</div>
);

const SoonCard = ({ title, body, files }: { title: string; body: string; files?: string }) => {
	const { t } = useI18n();
	const site = useSite();
	return (
		<Card soon>
			<CardHead title={title} chip={t("Coming soon")} />
			<p style={{ margin: 0, color: "#b8c0cc" }}>{body}</p>
			{files ? <span className="mono small">{files}</span> : null}
			<div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
				<a className="btn btn-s btn-sm" href={releasesUrl(site)}>
					{t("Watch releases on GitHub")}
				</a>
				<a className="btn btn-s btn-sm" href={`${repoUrl(site)}#build`}>
					{t("Build from source")}
				</a>
			</div>
		</Card>
	);
};

const MacPanel = ({ release, detected }: { release: ReleaseView; detected: Detected | null }) => {
	const { t } = useI18n();
	const files = release.files.macos;
	if (!files.length) {
		return (
			<SoonCard
				title="macOS"
				body={t("Arrives with the next release. Until then you can build it from source.")}
			/>
		);
	}
	const suggested = suggestedArch("macos", detected);
	return (
		<div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
			{/* The tabs name the panel; this heading names it when the page shows every panel without its script. */}
			<h3 className="sr-only panel-title">macOS</h3>
			<div
				style={{
					display: "grid",
					gridTemplateColumns: "repeat(auto-fit, minmax(min(300px, 100%), 1fr))",
					gap: 16,
				}}
			>
				{files.map((file) => {
					const primary = file.arch === suggested;
					return (
						<div
							key={file.name}
							className="card"
							style={{
								padding: 26,
								display: "flex",
								flexDirection: "column",
								gap: 14,
								borderColor: primary ? "rgb(70 146 246 / .5)" : undefined,
							}}
						>
							<div
								style={{
									display: "flex",
									alignItems: "center",
									gap: 10,
									flexWrap: "wrap",
								}}
							>
								<strong className="h" style={{ fontSize: 22, fontStretch: "108%" }}>
									{file.arch === "arm64" ? t("Apple silicon") : "Intel"}
								</strong>
								{isYours("macos", file.arch, detected) ? (
									<span className="chip chip-you" style={{ marginLeft: "auto" }}>
										{t("Your Mac")}
									</span>
								) : null}
							</div>
							<span className="mono small" style={{ overflowWrap: "anywhere" }}>
								{file.name} · {file.size}
							</span>
							<a
								className={`btn ${primary ? "btn-p" : "btn-s"}`}
								href={file.url}
								style={{ alignSelf: "flex-start" }}
								aria-label={`${t("Download .dmg")} ${file.name}`}
							>
								{t("Download .dmg")}
							</a>
						</div>
					);
				})}
			</div>
			<p className="small" style={{ margin: 0 }}>
				{t(
					"macOS 15 or later. Open the DMG and drag MaxHQ to Applications. Signed and notarized by Apple."
				)}{" "}
				<ReleaseLinks release={release} />
			</p>
		</div>
	);
};

const WindowsPanel = ({
	release,
	detected,
}: {
	release: ReleaseView;
	detected: Detected | null;
}) => {
	const { t } = useI18n();
	const files = release.files.windows;
	if (!files.length) {
		return (
			<SoonCard
				title="Windows"
				body={t(
					"Windows builds arrive with the next release. Windows 10 or later. The setup installs for your user alone and needs no admin rights. It has no code signature yet, so SmartScreen warns the first time: choose More info, then Run anyway. WSL distributions show up as devices of their own."
				)}
				files="MaxHQ_x64-setup.exe · MaxHQ_x64.msi · MaxHQ_aarch64-setup.exe · MaxHQ_aarch64.msi"
			/>
		);
	}
	const suggested = suggestedArch("windows", detected);
	const setups = files.filter((f) => f.kind === "setup");
	const msis = files.filter((f) => f.kind === "msi");
	return (
		<Card>
			<CardHead
				title="Windows"
				note={t("Windows 10 or later · installs for your user, no admin rights")}
			/>
			{setups.map((file) => (
				<FileRow
					key={file.name}
					title={
						file.arch === "arm64"
							? t("Arm64 · Surface and Snapdragon PCs")
							: t("x64 · most PCs")
					}
					file={file}
					primary={file.arch === suggested}
					yours={
						isYours("windows", file.arch, detected) ? yoursLabel("windows", t) : null
					}
					button={t("Download")}
				/>
			))}
			{msis.length ? (
				<details open={!setups.length} style={{ color: "#b8c0cc", fontSize: 14 }}>
					<summary
						style={{
							cursor: "pointer",
							color: "#e8ecf2",
							minHeight: 44,
							display: "flex",
							alignItems: "center",
						}}
					>
						{t("MSI packages for managed installs")}
					</summary>
					<ul
						className="mono small"
						style={{
							margin: 0,
							padding: "4px 0 0",
							listStyle: "none",
							display: "flex",
							flexDirection: "column",
							gap: 6,
						}}
					>
						{msis.map((file) => (
							<li key={file.name}>
								<a href={file.url}>{file.name}</a> · {file.size}
							</li>
						))}
					</ul>
				</details>
			) : null}
			<div className="callout">
				{t(
					"The installer has no code signature yet. SmartScreen warns the first time: choose More info, then Run anyway."
				)}
			</div>
			<p className="small" style={{ margin: 0 }}>
				<ReleaseLinks release={release} />
			</p>
		</Card>
	);
};

const LinuxPanel = ({ release, detected }: { release: ReleaseView; detected: Detected | null }) => {
	const { t } = useI18n();
	const files = release.files.linux;
	if (!files.length) {
		return (
			<SoonCard
				title="Linux"
				body={t(
					"The Linux desktop app arrives with the next release, as an AppImage, a .deb and an .rpm for x64 and arm64. It needs the glibc of Ubuntu 22.04 or newer. Running agents on a Linux server already works today: the app copies maxd there over SSH, nothing to install."
				)}
				files="MaxHQ_x64.AppImage · .deb · .rpm · MaxHQ_aarch64.AppImage · .deb · .rpm"
			/>
		);
	}
	const suggested = suggestedArch("linux", detected);
	const arches = (["x64", "arm64"] as const).filter((arch) => files.some((f) => f.arch === arch));
	return (
		<Card>
			<CardHead title="Linux" note={t("Ubuntu 22.04 glibc or newer")} />
			{arches.map((arch) => {
				const own = files.filter((f) => f.arch === arch);
				const primary = arch === suggested;
				return (
					<div key={arch} className={`file${primary ? " suggested" : ""}`}>
						<div
							style={{
								flex: "1 1 220px",
								minWidth: 0,
								display: "flex",
								flexDirection: "column",
							}}
						>
							<strong style={{ fontWeight: 650, color: "#f3f6fa" }}>{arch}</strong>
							<span className="mono small" style={{ overflowWrap: "anywhere" }}>
								{own.map((f) => `${f.name} · ${f.size}`).join("  ")}
							</span>
						</div>
						{isYours("linux", arch, detected) ? (
							<span className="chip chip-you">{t("Your PC")}</span>
						) : null}
						<div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
							{own.map((file, i) => {
								const label = file.kind ? KIND_LABELS[file.kind] : file.name;
								return (
									<a
										key={file.name}
										className={`btn btn-sm ${primary && i === 0 ? "btn-p" : "btn-s"}`}
										href={file.url}
										aria-label={`${label} · ${arch} · ${file.size}`}
									>
										{label}
									</a>
								);
							})}
						</div>
					</div>
				);
			})}
			<p className="small" style={{ margin: 0 }}>
				<ReleaseLinks release={release} />
			</p>
		</Card>
	);
};

const AndroidPanel = ({
	release,
	detected,
}: {
	release: ReleaseView;
	detected: Detected | null;
}) => {
	const { t } = useI18n();
	const files = release.files.android;
	if (!files.length) {
		return (
			<SoonCard
				title="Android"
				body={t(
					"The Android app arrives with a coming release, for Android 7.0 or later. Push notifications need a build with your own Firebase project, so the release APK has none yet."
				)}
				files="MaxHQ.apk"
			/>
		);
	}
	return (
		<Card>
			<CardHead title="Android" note={t("Android 7.0 or later")} />
			{files.map((file) => (
				<FileRow
					key={file.name}
					title={t("Android app")}
					file={file}
					primary
					yours={isYours("android", null, detected) ? yoursLabel("android", t) : null}
					button={t("Download")}
				/>
			))}
			<p style={{ margin: 0, color: "#b8c0cc", fontSize: 15 }}>
				{t(
					"Push notifications need a build with your own Firebase project, so the release APK has none yet."
				)}
			</p>
			<p className="small" style={{ margin: 0 }}>
				<ReleaseLinks release={release} />
			</p>
		</Card>
	);
};

const IphonePanel = () => {
	const { t } = useI18n();
	return (
		<Card>
			<CardHead title="iPhone" />
			<p style={{ margin: 0, color: "#b8c0cc" }}>
				{t("The beta is invite-only. It pairs with the desktop app by QR code.")}
			</p>
		</Card>
	);
};

/** The maxd builds and checksums: rarely needed, so they stay folded away. */
const OtherFiles = ({ release }: { release: ReleaseView }) => {
	const { t } = useI18n();
	if (!release.daemons.length && !release.checksums) return null;
	return (
		<details className="card" style={{ padding: "4px 24px", maxWidth: 820 }}>
			<summary
				style={{
					cursor: "pointer",
					color: "#e8ecf2",
					minHeight: 48,
					display: "flex",
					alignItems: "center",
					fontWeight: 600,
				}}
			>
				{t("Other files")}
			</summary>
			<div
				style={{ display: "flex", flexDirection: "column", gap: 12, padding: "4px 0 20px" }}
			>
				{release.daemons.length ? (
					<div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
						<span style={{ color: "#c9d0da", fontSize: 15 }}>
							{t(
								"maxd for Linux. The app copies it to your machines itself, so you only need it to set one up by hand."
							)}
						</span>
						<ul
							className="mono small"
							style={{
								margin: 0,
								padding: 0,
								listStyle: "none",
								display: "flex",
								flexDirection: "column",
								gap: 4,
							}}
						>
							{release.daemons.map((file) => (
								<li key={file.name} style={{ overflowWrap: "anywhere" }}>
									<a href={file.url}>{file.name}</a> · {file.size}
								</li>
							))}
						</ul>
					</div>
				) : null}
				{release.checksums ? (
					<div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
						<span style={{ color: "#c9d0da", fontSize: 15 }}>
							<a href={release.checksums.url}>SHA256SUMS</a>{" "}
							{t(
								"lists a checksum for every file. To check a download, run this in the folder you saved it to:"
							)}
						</span>
						<code
							className="mono"
							style={{
								fontSize: 13,
								color: "#e8ecf2",
								background: "#0b0e12",
								border: "1px solid #1c2129",
								borderRadius: 8,
								padding: "8px 12px",
								overflowX: "auto",
								whiteSpace: "nowrap",
							}}
						>
							{CHECK_COMMAND}
						</code>
					</div>
				) : null}
			</div>
		</details>
	);
};

const tagOf = (release: ReleaseView, system: System, t: Translate): string =>
	system === "iphone" ? t("beta") : filesOf(release, system).length ? release.tag : t("soon");

/**
 * The download section: a tab per system, the visitor's own opening first.
 * The prerendered page opens macOS; once the script knows the system it
 * switches, unless the reader already picked a tab.
 */
export const DownloadSection = ({
	release,
	detected,
}: {
	release: ReleaseView;
	detected: Detected | null;
}) => {
	const { t } = useI18n();
	const [selected, setSelected] = useState<System>("macos");
	const picked = useRef(false);
	const tabs = useRef<Partial<Record<System, HTMLButtonElement | null>>>({});

	useEffect(() => {
		if (!picked.current && detected?.system) setSelected(detected.system);
	}, [detected]);

	const choose = (system: System, focus = false) => {
		picked.current = true;
		setSelected(system);
		if (focus) tabs.current[system]?.focus();
	};

	const onKey = (event: KeyboardEvent<HTMLButtonElement>) => {
		const at = SYSTEMS.indexOf(selected);
		const next =
			event.key === "ArrowRight"
				? SYSTEMS[(at + 1) % SYSTEMS.length]
				: event.key === "ArrowLeft"
					? SYSTEMS[(at - 1 + SYSTEMS.length) % SYSTEMS.length]
					: event.key === "Home"
						? SYSTEMS[0]
						: event.key === "End"
							? SYSTEMS[SYSTEMS.length - 1]
							: undefined;
		if (!next) return;
		event.preventDefault();
		choose(next, true);
	};

	const version = release.tag.replace(/^v/, "");
	const panels: Record<System, ReactNode> = {
		macos: <MacPanel release={release} detected={detected} />,
		windows: <WindowsPanel release={release} detected={detected} />,
		linux: <LinuxPanel release={release} detected={detected} />,
		iphone: <IphonePanel />,
		android: <AndroidPanel release={release} detected={detected} />,
	};

	return (
		<section id="download" aria-labelledby="download-title" style={{ padding: "112px 0" }}>
			<div className="wrap" style={{ display: "flex", flexDirection: "column", gap: 32 }}>
				<SectionHead id="download-title" eyebrow={t("Download")} title={t("Get MaxHQ")}>
					<p className="lede">
						{t(
							"Version {{version}}, released {{date}}. The app checks for updates itself, and adds maxd to your Linux machines for you.",
							{ version, date: release.date }
						)}
					</p>
				</SectionHead>
				<div
					role="tablist"
					aria-label={t("Systems")}
					style={{ display: "flex", gap: 8, flexWrap: "wrap" }}
				>
					{SYSTEMS.map((system) => {
						const on = system === selected;
						const empty = system !== "iphone" && !filesOf(release, system).length;
						return (
							<button
								key={system}
								ref={(el) => {
									tabs.current[system] = el;
								}}
								type="button"
								role="tab"
								id={`tab-${system}`}
								aria-controls={`panel-${system}`}
								aria-selected={on}
								tabIndex={on ? 0 : -1}
								className={`tab${empty ? " dim" : ""}`}
								onClick={() => choose(system)}
								onKeyDown={onKey}
							>
								{SYSTEM_NAMES[system]}
								<span className="tag">{tagOf(release, system, t)}</span>
							</button>
						);
					})}
				</div>
				{SYSTEMS.map((system) => (
					<div
						key={system}
						role="tabpanel"
						id={`panel-${system}`}
						aria-labelledby={`tab-${system}`}
						hidden={system !== selected}
						// The iPhone panel has nothing to focus, so the panel itself takes focus.
						tabIndex={system === "iphone" ? 0 : undefined}
					>
						{panels[system]}
					</div>
				))}
				<OtherFiles release={release} />
			</div>
		</section>
	);
};
