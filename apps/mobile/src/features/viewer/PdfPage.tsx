// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A PDF on the iPhone, in a web view, which iOS draws, scrolls and zooms.
// Android's web view can't draw one, so PdfPage.android.tsx draws it
// through the system's renderer instead, behind the same props.

import { StyleSheet } from "react-native";
import { WebView } from "react-native-webview";

import { color } from "../../theme";

export type PdfPageProps = {
	/** The PDF's file URL in the media cache. */
	readonly url: string;
	/** The file's name, which a screen reader says for Android's view. */
	readonly name: string;
	/** Called once when it can't be shown. */
	readonly onError: () => void;
};

// The page loads only the file itself and runs no script.
const stays = ({ url }: { url: string }) => url.startsWith("file:") || url.startsWith("about:");

/** The PDF at `url`, filling the space it's given. */
export const PdfPage = ({ url, onError }: PdfPageProps) => (
	<WebView
		source={{ uri: url }}
		style={styles.page}
		originWhitelist={["*"]}
		onShouldStartLoadWithRequest={stays}
		javaScriptEnabled={false}
		setSupportMultipleWindows={false}
		allowsLinkPreview={false}
		dataDetectorTypes="none"
		onError={onError}
	/>
);

const styles = StyleSheet.create({
	page: { flex: 1, backgroundColor: color.background },
});
