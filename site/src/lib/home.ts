// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import type { DownloadsLatest, QualityRecord } from "./data";
import type { Detected } from "./detect";
import {
	pickFiles,
	type Arch,
	type FileKind,
	type FileSystem,
	type OfferedFile,
	type System,
} from "./files";
import type { Format } from "./format";
import type { Release } from "./release";

export type FileView = {
	name: string;
	url: string;
	size: string;
	arch: Arch | null;
	kind: FileKind | null;
};

/** The latest release as the download section shows it. */
export type ReleaseView = {
	tag: string;
	date: string;
	files: Record<FileSystem, FileView[]>;
	daemons: FileView[];
	checksums: FileView | null;
};

/** The figures under "Built in the open". Each is null when its data is missing. */
export type Numbers = {
	tests: string | null;
	lines: string | null;
	releases: { count: string; since: string } | null;
	countedOn: string | null;
};

const view =
	(fmt: Format) =>
	(file: OfferedFile): FileView => ({
		name: file.name,
		url: file.url,
		size: fmt.size(file.bytes),
		arch: file.arch,
		kind: file.kind,
	});

export const releaseView = (release: Release, fmt: Format): ReleaseView => {
	const offer = pickFiles(release);
	const show = view(fmt);
	return {
		tag: offer.tag,
		date: fmt.date(offer.publishedAt),
		files: {
			macos: offer.files.macos.map(show),
			windows: offer.files.windows.map(show),
			linux: offer.files.linux.map(show),
			android: offer.files.android.map(show),
		},
		daemons: offer.daemons.map(show),
		checksums: offer.checksums && show(offer.checksums),
	};
};

/**
 * The architecture to offer first on a system: the visitor's own when the
 * browser told us, else the one most people on that system have.
 */
export const suggestedArch = (system: System, detected: Detected | null): Arch =>
	detected?.system === system && detected.arch
		? detected.arch
		: system === "macos"
			? "arm64"
			: "x64";

/**
 * The one file to offer the visitor first: their system's installer for
 * their architecture, Apple silicon for a Mac the browser can't tell apart.
 * The page renders before it knows the system, so it starts with macOS. Null
 * for an iPhone, or a system the release has no file for.
 */
export const suggestedFile = (
	release: ReleaseView,
	detected: Detected | null
): { system: FileSystem; file: FileView } | null => {
	const system = detected?.system ?? "macos";
	if (system === "iphone") return null;
	const files = release.files[system];
	const arch = suggestedArch(system, detected);
	const file = files.find((f) => f.arch === null || f.arch === arch) ?? files[0];
	return file ? { system, file } : null;
};

export const numbers = (
	quality: QualityRecord | null,
	downloads: DownloadsLatest | null,
	fmt: Format
): Numbers => {
	const tests = quality?.tests;
	const testCount =
		tests && (tests.rust !== null || tests.typescript !== null)
			? (tests.rust ?? 0) + (tests.typescript ?? 0) + (tests.scripts ?? 0)
			: null;
	const loc = quality?.size.linesOfCode;
	const lines =
		loc && (loc.rust !== undefined || loc.typescript !== undefined)
			? (loc.rust ?? 0) + (loc.typescript ?? 0)
			: null;
	const releases = downloads?.releases.filter((r) => !r.prerelease) ?? [];
	const first = releases.at(-1);
	return {
		// The count keeps growing between runs, so the page rounds it down and says so.
		tests: testCount === null ? null : `${fmt.atLeast(testCount)}+`,
		lines: lines === null ? null : fmt.compact(lines),
		releases: first
			? { count: fmt.number(releases.length), since: fmt.date(first.publishedAt) }
			: null,
		countedOn: quality ? fmt.date(quality.date) : null,
	};
};
