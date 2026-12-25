// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A PDF on the iPhone, in a web view, which iOS draws, scrolls and zooms.
// Android's web view can't draw one, so PdfPage.android.tsx draws it
// through the system's renderer instead, behind the same props.

import { WebFile } from "./WebFile";

/** What a page that shows one file takes, a PDF or a video. */
export type FilePageProps = {
	/** The file's URL in the media cache. */
	readonly url: string;
	/** The file's name, which a screen reader says for Android's view. */
	readonly name: string;
	/** Called once when it can't be shown. */
	readonly onError: () => void;
};

/** The PDF at `url`, filling the space it's given. */
export const PdfPage = ({ url, onError }: FilePageProps) => (
	<WebFile source={{ uri: url }} dataDetectorTypes="none" onError={onError} />
);
