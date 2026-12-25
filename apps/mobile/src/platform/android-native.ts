// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The Android app's own native module, MaxhqAndroidModule in the push
// module: the share sheet with a file, the system's installer, whether this
// build may use it, and time to run off the screen. The iPhone has none of
// it, and an Android build from before the module has none either, so each
// caller checks for null and does without.

import { requireOptionalNativeModule } from "expo";

type MaxhqAndroid = {
	/** The share sheet with the file at a content URI, headed `title`. */
	share(uri: string, mime: string, title: string): void;
	/** Whether this build asks to install packages, as only the GitHub APK does. */
	requestsInstalls(): boolean;
	/** The system's installer on the APK at a content URI. */
	install(uri: string): void;
	/** Starts the task that keeps the app running off the screen (background.ts). Older builds have none. */
	hold?(): void;
};

/** The module, or null on an iPhone and an Android build without it. */
export const androidNative = requireOptionalNativeModule<MaxhqAndroid>("MaxhqAndroid");
