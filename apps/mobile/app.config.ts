// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The Expo config. `expo prebuild` writes `ios/` and `android/` from it, so
// neither is kept in git. APP_VARIANT picks development or production, and
// signing comes from the git-ignored ios.local.json (see scripts/ios-config.ts).
// The version is MaxHQ's one version, from the root Cargo.toml, and the build
// number is native-build.json's or the release workflow's (see
// scripts/native.ts), on iOS and Android alike. scripts/android-config.ts
// fits the Android project to the Rust core's build, and
// scripts/push-android.ts leaves FCM to the push module's service.

import type { ExpoConfig } from "expo/config";

import { repoVersion } from "../../scripts/release/version.mjs";
import { googleServicesFile, withAndroidConfig } from "./scripts/android-config.ts";
import { buildLocal, DEVICE_ENV, iosConfig, resolveVariant } from "./scripts/ios-config.ts";
import { BUILD_NUMBER_ENV, resolveBuildNumber } from "./scripts/native.ts";
import { withAndroidPush } from "./scripts/push-android.ts";
import { withPushExtension } from "./scripts/push-extension.ts";
import { releaseExtra } from "./scripts/release-config.ts";
import nativeBuild from "./native-build.json";

const variant = resolveVariant(process.env.APP_VARIANT);
const ios = iosConfig(variant, buildLocal(__dirname, process.env), process.env[DEVICE_ENV] === "1");

const version = repoVersion();
const buildNumber = String(resolveBuildNumber(nativeBuild, process.env[BUILD_NUMBER_ENV]));

// Android push needs Firebase's file, which stays out of git until the owner
// adds a Firebase project. Prebuild copies it in and applies Google's Gradle
// plugin, which reads it.
const googleServices = googleServicesFile(__dirname);
const androidPush = googleServices !== undefined;

// An Android-only build leaves iOS's entitlements alone. The icon and its
// tint are Android's: the status bar shows the icon's shape in white.
const notifications: [string, unknown] = [
	"expo-notifications",
	{
		icon: "./assets/notification-icon.png",
		color: "#4692F6",
		enableRemoteNotifications: ios.push,
	},
];

const config: ExpoConfig = {
	name: ios.name,
	slug: "maxhq",
	scheme: ios.scheme,
	version,
	orientation: "portrait",
	// iOS reads this from Info.plist. Android needs expo-system-ui to apply
	// it, which package.json links on Android only, so the iPhone app stays
	// as it was.
	userInterfaceStyle: "dark",
	// The desktop app's icon, full bleed: iOS and Android round the corners.
	icon: "./assets/icon.png",
	ios: {
		bundleIdentifier: ios.bundleIdentifier,
		buildNumber,
		supportsTablet: true,
		entitlements: ios.entitlements,
		infoPlist: ios.infoPlist,
		// What the app collects, for Apple: only the count someone said yes
		// to, which nothing ties to them. Prebuild adds the reasons React
		// Native has for the system calls it makes.
		privacyManifests: {
			NSPrivacyTracking: false,
			NSPrivacyCollectedDataTypes: [
				{
					NSPrivacyCollectedDataType: "NSPrivacyCollectedDataTypeProductInteraction",
					NSPrivacyCollectedDataTypeLinked: false,
					NSPrivacyCollectedDataTypeTracking: false,
					NSPrivacyCollectedDataTypePurposes: [
						"NSPrivacyCollectedDataTypePurposeAnalytics",
					],
				},
			],
		},
		...(ios.appleTeamId ? { appleTeamId: ios.appleTeamId } : {}),
	},
	android: {
		package: ios.bundleIdentifier,
		versionCode: Number(buildNumber),
		// The phone's data holds files from your devices, so it stays out of
		// backups, as the core keeps it out of them on iOS.
		allowBackup: false,
		// The media library asks for this to read chosen photos; saving one
		// needs no read access.
		blockedPermissions: ["android.permission.READ_MEDIA_VISUAL_USER_SELECTED"],
		adaptiveIcon: {
			foregroundImage: "./assets/adaptive-icon.png",
			backgroundColor: "#14181F",
		},
		...(googleServices ? { googleServicesFile: googleServices } : {}),
	},
	plugins: [
		[
			"expo-camera",
			{
				cameraPermission:
					"Allow MaxHQ to use the camera to scan the pairing code your Mac shows and to take photos you send to an agent.",
				microphonePermission: false,
				recordAudioAndroid: false,
				barcodeScannerEnabled: true,
			},
		],
		// The picture viewer turns with the device and saves to Photos, asking
		// only to add pictures, never to read them.
		["expo-screen-orientation", { initialOrientation: "PORTRAIT_UP" }],
		[
			"expo-media-library",
			{
				savePhotosPermission: "Allow MaxHQ to add the pictures you save to your photos.",
				granularPermissions: [],
			},
		],
		// Photos, videos and files you attach to a message. Nothing is recorded.
		[
			"expo-image-picker",
			{
				photosPermission:
					"Allow MaxHQ to read the photos and videos you choose to send to an agent.",
				cameraPermission:
					"Allow MaxHQ to use the camera to scan the pairing code your Mac shows and to take photos you send to an agent.",
				microphonePermission: false,
			},
		],
		"expo-document-picker",
		// Push needs a signed build on iOS, which sets its own aps-environment,
		// and Firebase's file on Android.
		...(ios.push || androidPush ? [notifications] : []),
	],
	extra: {
		appVariant: variant,
		push: ios.push,
		fcm: androidPush,
		// Left out when unset, since the manifest turns null into {}.
		...(ios.appGroup ? { appGroup: ios.appGroup } : {}),
		...releaseExtra(process.env),
	},
};

// A signed build gets the extension that shows what each push says. The
// Android changes only reach the Android project.
export default withAndroidPush(
	withAndroidConfig(
		ios.push && ios.appleTeamId
			? withPushExtension(config, {
					bundleIdentifier: `${ios.bundleIdentifier}.push`,
					teamId: ios.appleTeamId,
					keychainGroup: `$(AppIdentifierPrefix)${ios.bundleIdentifier}`,
					version,
					buildNumber,
				})
			: config
	)
);
