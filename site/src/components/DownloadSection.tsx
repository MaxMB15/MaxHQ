// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { Detected } from "../lib/detect";
import { SYSTEMS, type Arch, type FileKind, type System } from "../lib/files";
import { suggestedArch, type FileView, type ReleaseView } from "../lib/home";
import { useI18n, type Translate } from "../lib/i18n";
import { buildUrl, releasesUrl, useSite } from "../lib/site";

export const SYSTEM_NAMES: Record<System, string> = {
	macos: "macOS",
	windows: "Windows",
	linux: "Linux",
	iphone: "iPhone",
	android: "Android",
};

const filesOf = (release: ReleaseView, system: System): FileView[] =>
	system === "iphone" ? [] : release.files[system];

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
		<h2 className="h" style={{ fontSize: 22, fontStretch: "108%" }}>
			{title}
		</h2>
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

/** The links a system without files offers instead: earlier releases, and the source. */
const ElsewhereLinks = ({ releases }: { releases: string }) => {
	const { t } = useI18n();
	const site = useSite();
	return (
		<div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
			<a className="btn btn-s btn-sm" href={releasesUrl(site)}>
				{releases}
			</a>
			<a className="btn btn-s btn-sm" href={buildUrl(site)}>
				{t("Build from source")}
			</a>
		</div>
	);
};

/**
 * A desktop system the latest release has no files for. Every release ships
 * all three, so this shows only when one failed to upload.
 */
const MissingCard = ({ system }: { system: System }) => {
	const { t } = useI18n();
	const os = SYSTEM_NAMES[system];
	return (
		<Card soon>
			<CardHead title={os} />
			<p style={{ margin: 0, color: "#b8c0cc" }}>
				{t(
					"The latest release has no files for {{os}}. An earlier release on GitHub may have them, or you can build MaxHQ from source.",
					{ os }
				)}
			</p>
			<ElsewhereLinks releases={t("All releases")} />
		</Card>
	);
};

const MacPanel = ({ release, detected }: { release: ReleaseView; detected: Detected | null }) => {
	const { t } = useI18n();
	const files = release.files.macos;
	if (!files.length) return <MissingCard system="macos" />;
	const suggested = suggestedArch("macos", detected);
	return (
		<div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
			{/* The tabs name the panel; this heading names it when the page shows every panel without its script. */}
			<h2 className="sr-only panel-title">macOS</h2>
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
	if (!files.length) return <MissingCard system="windows" />;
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
	if (!files.length) return <MissingCard system="linux" />;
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
				{t(
					"The AppImage runs on most distributions without installing. The .deb is for Debian and Ubuntu, the .rpm for Fedora and RHEL."
				)}{" "}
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
			<Card soon>
				<CardHead title="Android" chip={t("Coming soon")} />
				<p style={{ margin: 0, color: "#b8c0cc" }}>
					{t(
						"No release carries the APK yet, so for now you build it from source. It runs on Android 7.0 or later, and push notifications need a build with your own Firebase project."
					)}
				</p>
				<ElsewhereLinks releases={t("Watch releases on GitHub")} />
			</Card>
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

/**
 * The tab's tag: the release for a system with files, beta for the iPhone,
 * soon for Android until its APK ships, and nothing for a desktop system a
 * release lacks.
 */
const tagOf = (release: ReleaseView, system: System, t: Translate): string | null =>
	system === "iphone"
		? t("beta")
		: filesOf(release, system).length
			? release.tag
			: system === "android"
				? t("soon")
				: null;

/**
 * A tab per system, the visitor's own opening first. The prerendered page
 * opens macOS; once the script knows the system it switches, unless the
 * reader already picked a tab.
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

	const panels: Record<System, ReactNode> = {
		macos: <MacPanel release={release} detected={detected} />,
		windows: <WindowsPanel release={release} detected={detected} />,
		linux: <LinuxPanel release={release} detected={detected} />,
		iphone: <IphonePanel />,
		android: <AndroidPanel release={release} detected={detected} />,
	};

	return (
		<div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
			<div
				role="tablist"
				aria-label={t("Systems")}
				style={{ display: "flex", gap: 8, flexWrap: "wrap" }}
			>
				{SYSTEMS.map((system) => {
					const on = system === selected;
					const empty = system !== "iphone" && !filesOf(release, system).length;
					const tag = tagOf(release, system, t);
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
							{tag ? <span className="tag">{tag}</span> : null}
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
		</div>
	);
};
