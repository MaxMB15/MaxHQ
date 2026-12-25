// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A file from the media cache in a web view, which draws and plays what
// React Native can't, such as a PDF on the iPhone and a video on both. The
// page loads only the file itself and runs no script.

import { StyleSheet } from "react-native";
import { WebView, type WebViewProps } from "react-native-webview";

import { color } from "../../theme";

const stays = ({ url }: { url: string }) => url.startsWith("file:") || url.startsWith("about:");

/** The page `source` names, filling the space it's given. */
export const WebFile = (props: WebViewProps & Required<Pick<WebViewProps, "source">>) => (
	<WebView
		{...props}
		style={styles.page}
		originWhitelist={["*"]}
		onShouldStartLoadWithRequest={stays}
		javaScriptEnabled={false}
		setSupportMultipleWindows={false}
		allowsLinkPreview={false}
	/>
);

const styles = StyleSheet.create({
	page: { flex: 1, backgroundColor: color.background },
});
