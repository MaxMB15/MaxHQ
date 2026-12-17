// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import type { Release, ReleaseAsset } from "./release";

/** A system with a tab in the download section. */
export type System = "macos" | "windows" | "linux" | "iphone" | "android";

export const SYSTEMS: readonly System[] = ["macos", "windows", "linux", "iphone", "android"];

/** The systems the release can hold files for. The iPhone app ships through TestFlight. */
export type FileSystem = Exclude<System, "iphone">;

export type Arch = "arm64" | "x64";

export type FileKind = "dmg" | "setup" | "msi" | "appimage" | "deb" | "rpm" | "apk";

/**
 * Every installer the site offers, by its exact name in the release, in the
 * order the section lists them. The release workflow names them, and a file
 * the release doesn't have is left out.
 */
export const FILES = [
	{ name: "MaxHQ_aarch64.dmg", system: "macos", arch: "arm64", kind: "dmg" },
	{ name: "MaxHQ_x64.dmg", system: "macos", arch: "x64", kind: "dmg" },
	{ name: "MaxHQ_x64-setup.exe", system: "windows", arch: "x64", kind: "setup" },
	{ name: "MaxHQ_aarch64-setup.exe", system: "windows", arch: "arm64", kind: "setup" },
	{ name: "MaxHQ_x64.msi", system: "windows", arch: "x64", kind: "msi" },
	{ name: "MaxHQ_aarch64.msi", system: "windows", arch: "arm64", kind: "msi" },
	{ name: "MaxHQ_x64.AppImage", system: "linux", arch: "x64", kind: "appimage" },
	{ name: "MaxHQ_x64.deb", system: "linux", arch: "x64", kind: "deb" },
	{ name: "MaxHQ_x64.rpm", system: "linux", arch: "x64", kind: "rpm" },
	{ name: "MaxHQ_aarch64.AppImage", system: "linux", arch: "arm64", kind: "appimage" },
	{ name: "MaxHQ_aarch64.deb", system: "linux", arch: "arm64", kind: "deb" },
	{ name: "MaxHQ_aarch64.rpm", system: "linux", arch: "arm64", kind: "rpm" },
	{ name: "MaxHQ.apk", system: "android", arch: null, kind: "apk" },
] as const satisfies readonly {
	name: string;
	system: FileSystem;
	arch: Arch | null;
	kind: FileKind;
}[];

/**
 * The daemon builds the app copies to the Linux machines and Windows PCs you
 * add, offered on their own for setting one up by hand. For a Mac that's the
 * .pkg. The release has the bare program too, for the app to fetch, but a
 * person who downloads that one still has to install it.
 */
export const DAEMONS = [
	{ name: "maxd_aarch64.pkg", arch: "arm64" },
	{ name: "maxd_x64.pkg", arch: "x64" },
	{ name: "maxd-x86_64-unknown-linux-musl", arch: "x64" },
	{ name: "maxd-aarch64-unknown-linux-musl", arch: "arm64" },
	{ name: "maxd-x86_64-pc-windows-msvc", arch: "x64" },
	{ name: "maxd-aarch64-pc-windows-msvc", arch: "arm64" },
] as const satisfies readonly { name: string; arch: Arch }[];

export const CHECKSUMS = "SHA256SUMS";

export type OfferedFile = {
	name: string;
	url: string;
	bytes: number;
	arch: Arch | null;
	/** Null for files that aren't installers: the daemon and the checksums. */
	kind: FileKind | null;
};

export type Offer = {
	tag: string;
	publishedAt: string;
	files: Record<FileSystem, OfferedFile[]>;
	daemons: OfferedFile[];
	checksums: OfferedFile | null;
};

/** A file that has finished uploading, so its link never 404s. */
const ready = (release: Release, name: string): ReleaseAsset | undefined =>
	release.assets.find((a) => a.name === name && a.state === "uploaded" && a.size > 0);

const offered = (asset: ReleaseAsset, arch: Arch | null, kind: FileKind | null): OfferedFile => ({
	name: asset.name,
	url: asset.url,
	bytes: asset.size,
	arch,
	kind,
});

/**
 * What the download section offers from a release. Names it doesn't know,
 * updater archives and signatures among them, are left out, and so is a file
 * that hasn't finished uploading.
 */
export const pickFiles = (release: Release): Offer => {
	const files: Record<FileSystem, OfferedFile[]> = {
		macos: [],
		windows: [],
		linux: [],
		android: [],
	};
	for (const file of FILES) {
		const asset = ready(release, file.name);
		if (asset) files[file.system].push(offered(asset, file.arch, file.kind));
	}
	const daemons = DAEMONS.flatMap((d) => {
		const asset = ready(release, d.name);
		return asset ? [offered(asset, d.arch, null)] : [];
	});
	const sums = ready(release, CHECKSUMS);
	return {
		tag: release.tag,
		publishedAt: release.publishedAt,
		files,
		daemons,
		checksums: sums ? offered(sums, null, null) : null,
	};
};

/** Whether a system has any file to download, and so isn't "coming soon". */
export const hasFiles = (offer: Offer | null, system: System): boolean =>
	system !== "iphone" && (offer?.files[system].length ?? 0) > 0;
