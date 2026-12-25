// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A video with the system's own controls, in a web view, on iOS and Android
// alike. It starts at once, since you tapped it to play.

import { videoSource } from "./file";
import type { FilePageProps } from "./PdfPage";
import { WebFile } from "./WebFile";

/**
 * What WebKit reports for a file it hands to its own player, as a load that
 * failed: "Plug-in handled load". The video plays all the same.
 */
const HANDED_TO_PLAYER = 204;

/** The video at `url`, filling the space it's given. */
export const VideoPage = ({ url, onError }: FilePageProps) => (
	<WebFile
		source={videoSource(url)}
		allowFileAccess
		allowsInlineMediaPlayback
		allowsFullscreenVideo
		mediaPlaybackRequiresUserAction={false}
		onError={(event) => {
			// Left alone, the web view would cover the player with the error.
			if (event.nativeEvent.code === HANDED_TO_PLAYER) event.preventDefault();
			else onError();
		}}
	/>
);
