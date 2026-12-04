// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What app.config.ts needs to know about signing and the two variants. The
// Team ID and bundle ID live in apps/mobile/ios.local.json, which git ignores,
// so no real ID is ever in the repo. The variants are development and
// production.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export type AppVariant = "development" | "production";

export type IosLocal = { teamId: string; bundleId: string };

export const LOCAL_FILE = "apps/mobile/ios.local.json";
export const FALLBACK_BUNDLE_ID = "com.example.maxhq";

// The scripts set this for any build that goes to a real iPhone. Without it a
// missing local file means a simulator build, which needs no signing.
export const DEVICE_ENV = "MAXHQ_IOS_DEVICE";

// `pnpm mobile:sim-app` sets this for the build a leased Simulator runs,
// which leaves the local file out: the example bundle ID, no team and no
// entitlements, so it never shares a Keychain or an app group with the
// real app.
export const TEST_BUILD_ENV = "MAXHQ_IOS_TEST_BUILD";

export const MISSING_LOCAL = `Add ${LOCAL_FILE} with your Team ID and bundle ID before building for a device.`;

const TEAM_ID = /^[A-Z0-9]{10}$/;
const BUNDLE_ID = /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;

const VARIANTS = {
	development: { name: "MaxHQ Dev", scheme: "maxhq-dev", suffix: ".dev" },
	production: { name: "MaxHQ", scheme: "maxhq", suffix: "" },
} as const;

// Production unless asked otherwise.
export const resolveVariant = (value: string | undefined): AppVariant =>
	value === "development" ? "development" : "production";

// Checks the local file's text. Each error names the file and never echoes
// what's in it.
export const parseIosLocal = (text: string): IosLocal => {
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		throw new Error(
			`${LOCAL_FILE} isn't valid JSON; copy ios.local.example.json and fill it in.`
		);
	}
	const { teamId, bundleId } = (value ?? {}) as Record<string, unknown>;
	if (typeof teamId !== "string" || !TEAM_ID.test(teamId)) {
		throw new Error(`${LOCAL_FILE} needs "teamId" set to your 10-character Apple Team ID.`);
	}
	if (typeof bundleId !== "string" || !BUNDLE_ID.test(bundleId)) {
		throw new Error(
			`${LOCAL_FILE} needs "bundleId" set to a reverse-DNS ID such as com.example.maxhq.`
		);
	}
	return { teamId, bundleId };
};

// The variables the release workflows keep the IDs in.
export const IDS_ENV = { teamId: "IOS_TEAM_ID", bundleId: "IOS_BUNDLE_ID" } as const;

// The local file's text from those variables, for `mobile.ts write-ids`,
// checked as the builds read it.
export const iosLocalFromEnv = (env: Record<string, string | undefined>): string => {
	const ids = parseIosLocal(
		JSON.stringify({ teamId: env[IDS_ENV.teamId], bundleId: env[IDS_ENV.bundleId] })
	);
	return `${JSON.stringify(ids, null, "\t")}\n`;
};

// The local file, or null when it isn't there.
export const readIosLocal = (appDir: string): IosLocal | null => {
	const file = join(appDir, "ios.local.json");
	return existsSync(file) ? parseIosLocal(readFileSync(file, "utf8")) : null;
};

// The local file a build uses: none for a test build.
export const buildLocal = (
	appDir: string,
	env: Record<string, string | undefined>
): IosLocal | null => (env[TEST_BUILD_ENV] === "1" ? null : readIosLocal(appDir));

export type IosConfig = {
	name: string;
	scheme: string;
	bundleIdentifier: string;
	appleTeamId?: string;
	entitlements: Record<string, unknown>;
	infoPlist: Record<string, unknown>;
	push: boolean;
	appGroup: string | null;
};

// iOS asks once before the app reaches a device's network access on the
// local network, and shows this line. App Transport Security lets plain
// http through to local addresses only, such as a page on a forwarded port
// at 127.0.0.1; everything else still needs https.
//
// The iPhone may turn every way, but expo-screen-orientation keeps the app
// upright except while a picture shows whole (src/ui/orientation.ts). Prebuild
// warns that this list overrides the config's `orientation`, which still sets
// Android's.
const INFO_PLIST = {
	NSLocalNetworkUsageDescription: "MaxHQ reaches your Mac and other devices on your network.",
	NSAppTransportSecurity: { NSAllowsLocalNetworking: true },
	UISupportedInterfaceOrientations: [
		"UIInterfaceOrientationPortrait",
		"UIInterfaceOrientationPortraitUpsideDown",
		"UIInterfaceOrientationLandscapeLeft",
		"UIInterfaceOrientationLandscapeRight",
	],
};

// The signed build gets push, an app group and a Keychain access group, all
// from the variant's bundle ID. The unsigned simulator fallback gets none.
export const iosConfig = (
	variant: AppVariant,
	local: IosLocal | null,
	device: boolean
): IosConfig => {
	const { name, scheme, suffix } = VARIANTS[variant];
	if (!local) {
		if (device) throw new Error(MISSING_LOCAL);
		return {
			name,
			scheme,
			bundleIdentifier: FALLBACK_BUNDLE_ID + suffix,
			entitlements: {},
			infoPlist: INFO_PLIST,
			push: false,
			appGroup: null,
		};
	}
	const bundleIdentifier = local.bundleId + suffix;
	const appGroup = `group.${bundleIdentifier}`;
	return {
		name,
		scheme,
		bundleIdentifier,
		appleTeamId: local.teamId,
		entitlements: {
			"aps-environment": variant === "development" ? "development" : "production",
			"com.apple.security.application-groups": [appGroup],
			"keychain-access-groups": [`$(AppIdentifierPrefix)${bundleIdentifier}`],
			// Prompts come as time-sensitive, so they break through Focus.
			"com.apple.developer.usernotifications.time-sensitive": true,
		},
		infoPlist: INFO_PLIST,
		push: true,
		appGroup,
	};
};
