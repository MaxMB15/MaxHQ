// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// How long a video on the phone runs, and a small picture from near its
// start, from the app's own native modules: modules/maxhq-media on the
// iPhone, and MaxhqAndroidModule in the push module on Android. A build from
// before them has neither, and a video the system can't read gives neither,
// so each caller does without.

import { requireOptionalNativeModule } from "expo";

import { OS } from "./os";

/** What a video looks like: its length in milliseconds, and its poster as a `data:` URL. */
export type VideoLook = { readonly length: number; readonly poster: string };

type LooksAtVideos = {
	/** The look of the video at `path`, its poster within `edge` pixels either way. */
	videoLook?(path: string, edge: number): Promise<VideoLook>;
};

const native = requireOptionalNativeModule<LooksAtVideos>(
	OS === "ios" ? "MaxhqMedia" : "MaxhqAndroid"
);

/** The poster's long edge in pixels: the strip's small frame on the sharpest screens. */
const EDGE = 144;

/** The look of the video at `path`, or null when the phone can't tell. */
export const videoLook = async (path: string): Promise<VideoLook | null> => {
	try {
		return (await native?.videoLook?.(path, EDGE)) ?? null;
	} catch (error) {
		console.warn("Couldn't look at a video", error);
		return null;
	}
};
