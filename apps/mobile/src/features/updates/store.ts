// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The phone's updates: this build, read from its Expo config, and what it
// knows of the newest release's iPhone and Android builds. The prefs stay
// in a file in the app's documents, as the dispatcher's do; whether a check
// is running or failed lasts for this run only. The APK from GitHub
// downloads its update into the cache and hands it to Android's installer.
// What fails says so in a banner.

import { t } from "@maxhq/shared/i18n";

import Constants from "expo-constants";
import { Directory, File, Paths } from "expo-file-system";
import { Linking } from "react-native";
import { createStore } from "zustand";

import { platform } from "../../platform";
import { notifyError } from "../../ui/notice";
import { androidNative } from "../../platform/android-native";
import {
	afterCheck,
	type AndroidBuild,
	apkToInstall,
	type CheckOutcome,
	type CheckState,
	DEFAULT_PREFS,
	dueForCheck,
	manifestUrl,
	outcomeOf,
	readPrefs,
	reasonOf,
	type ThisBuild,
	type UpdatePrefs,
	updateLinks,
} from "./updates";

const config = Constants.expoConfig;

const extra = (key: string): string | null => {
	const value: unknown = config?.extra?.[key];
	return typeof value === "string" && value ? value : null;
};

/**
 * The build number: the iPhone's for TestFlight, or the APK's version code,
 * which is the same number on the same release. An APK whose config names no
 * version code falls back to the iPhone's.
 */
const buildNumber = (): number | null => {
	const value =
		platform.updatesThrough === "testflight"
			? config?.ios?.buildNumber
			: (config?.android?.versionCode ?? config?.ios?.buildNumber);
	const number = Number(value);
	return value !== undefined && Number.isSafeInteger(number) && number > 0 ? number : null;
};

/**
 * This build: its version and build number, the repository whose latest
 * release names the newest build, its App Store ID, and whether it asks to
 * install packages, as only the APK from GitHub does. A build made on the
 * Mac has neither repository nor ID, so it doesn't look for updates.
 */
export const thisBuild: ThisBuild & {
	readonly repo: string | null;
	readonly appStoreId: string | null;
	readonly requestsInstalls: boolean;
} = {
	version: config?.version ?? null,
	build: buildNumber(),
	repo: extra("releasesRepo"),
	appStoreId: extra("appStoreId"),
	requestsInstalls: androidNative?.requestsInstalls() ?? false,
};

// Where the APK from GitHub downloads its update.
const apks = () => new Directory(Paths.cache, "updates");

const APK_NAME = /^MaxHQ-([0-9]+)\.apk$/;

/**
 * Lets go of a downloaded APK once it's installed, as this build or an
 * older one. It's large, and Android empties the cache only when space
 * runs low.
 */
const clearInstalled = () => {
	const current = thisBuild.build;
	if (!thisBuild.requestsInstalls || current === null) return;
	try {
		const folder = apks();
		if (!folder.exists) return;
		const newer = folder
			.list()
			.some((entry) => Number(APK_NAME.exec(entry.name)?.[1] ?? 0) > current);
		if (!newer) folder.delete();
	} catch {
		// Left for Android to clear with the rest of the cache.
	}
};
clearInstalled();

const kept = () => new File(Paths.document, "updates.json");

const load = (): UpdatePrefs => {
	try {
		const file = kept();
		return readPrefs(file.exists ? file.textSync() : null);
	} catch {
		return DEFAULT_PREFS;
	}
};

export const updates = createStore<CheckState>(() => ({
	...load(),
	checking: false,
	failure: null,
}));

const prefsOf = ({ autoCheck, dismissed, checkedAt, newest }: CheckState): UpdatePrefs => ({
	autoCheck,
	dismissed,
	checkedAt,
	newest,
});

const keep = (change: Partial<CheckState>) => {
	updates.setState(change);
	try {
		kept().write(JSON.stringify(prefsOf(updates.getState())));
	} catch {
		// Kept for this run only; the next launch starts from the defaults.
	}
};

/** How long a check waits for GitHub. */
const TIMEOUT = 15_000;

/** Reads mobile.json now, unless a check is running or this build doesn't look. */
export const checkNow = async (): Promise<void> => {
	const repo = thisBuild.repo;
	if (!repo || updates.getState().checking) return;
	updates.setState({ checking: true, failure: null });
	const abort = new AbortController();
	const timer = setTimeout(() => abort.abort(), TIMEOUT);
	let outcome: CheckOutcome;
	try {
		const response = await fetch(manifestUrl(repo), {
			cache: "no-store",
			signal: abort.signal,
		});
		outcome = outcomeOf(response.status, await response.text());
	} catch (error) {
		outcome = {
			kind: "failed",
			reason: abort.signal.aborted ? t("Timed out") : reasonOf(error),
		};
	} finally {
		clearTimeout(timer);
	}
	keep({
		...afterCheck(prefsOf(updates.getState()), outcome, Date.now()),
		checking: false,
		failure: outcome.kind === "failed" ? outcome.reason : null,
	});
};

/** Checks when the app opens or comes back, if that's on and the last check is old. */
export const checkIfDue = () => {
	if (thisBuild.repo && dueForCheck(updates.getState(), Date.now())) void checkNow();
};

/** Keeps whether the phone also checks when the app opens. */
export const keepAutoCheck = (autoCheck: boolean) => keep({ autoCheck });

/** Hides the update banner for this version only. */
export const dismiss = (version: string) => keep({ dismissed: version });

/** The APK's download while one runs: its bytes so far of `total`, which is 0 until it's known. */
export const downloading = createStore<{ readonly written: number; readonly total: number } | null>(
	() => null
);

/**
 * The newest APK in the cache, downloaded unless it's there already, as
 * after the installer was closed. Only the newest is kept. It downloads
 * under another name and takes its own once whole, so a download cut short
 * starts over.
 */
const downloaded = async (apk: AndroidBuild): Promise<File> => {
	const folder = apks();
	const file = new File(folder, `MaxHQ-${apk.build}.apk`);
	if (file.exists) return file;
	if (folder.exists) folder.delete();
	folder.create({ intermediates: true });
	const part = new File(folder, `MaxHQ-${apk.build}.part`);
	await File.downloadFileAsync(apk.apkUrl, part, {
		onProgress: ({ bytesWritten, totalBytes }) =>
			downloading.setState({ written: bytesWritten, total: Math.max(totalBytes, 0) }, true),
	});
	await part.move(file);
	return file;
};

/**
 * Downloads the newest APK and hands it to Android's installer. The
 * installer asks before it installs and, the first time, sends you to allow
 * installs from MaxHQ, so the consent is Android's own.
 */
const installUpdate = async (apk: AndroidBuild): Promise<void> => {
	if (!androidNative || downloading.getState()) return;
	downloading.setState({ written: 0, total: 0 }, true);
	let file: File;
	try {
		file = await downloaded(apk);
	} catch (error) {
		notifyError(t("Couldn't download the update."), reasonOf(error));
		return;
	} finally {
		downloading.setState(null, true);
	}
	try {
		androidNative.install(file.contentUri);
	} catch (error) {
		notifyError(t("Couldn't open Android's installer."), reasonOf(error));
	}
};

/**
 * Updates this phone: on iOS it opens this app's page in TestFlight, else
 * TestFlight; on Android the APK from GitHub installs the newest APK in
 * place, and a copy from Google Play opens its download. Says so when
 * none opens.
 */
export const openUpdate = async (): Promise<void> => {
	const apk = apkToInstall(
		platform.updatesThrough,
		thisBuild.requestsInstalls,
		updates.getState().newest
	);
	if (apk) return installUpdate(apk);
	for (const url of updateLinks(platform.updatesThrough, thisBuild, updates.getState().newest)) {
		try {
			await Linking.openURL(url);
			return;
		} catch {
			// The next link.
		}
	}
	notifyError(t("Couldn't open TestFlight."));
};
