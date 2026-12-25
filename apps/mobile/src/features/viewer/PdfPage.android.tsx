// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A PDF on Android, through the system's PdfRenderer in the app's own
// native view (PdfView.kt in the push module), since Android's web view
// can't draw one. The pages sit one under another at the screen's width;
// a finger scrolls them, a pinch zooms up to five times and a double tap
// zooms in or back out. A file the renderer can't open, such as one with a
// password, and a build without the view, both call `onError`.

import { requireNativeView } from "expo";
import { useEffect } from "react";
import { type NativeSyntheticEvent, StyleSheet, type ViewProps } from "react-native";

import { androidNative } from "../../platform/android-native";
import { color } from "../../theme";
import type { FilePageProps } from "./PdfPage";

type NativeProps = ViewProps & {
	readonly source: string;
	readonly onError: (event: NativeSyntheticEvent<{ message: string }>) => void;
};

// Looked up once the module is known to be there, since a view the build
// lacks can't be drawn at all.
const NativePdf = androidNative ? requireNativeView<NativeProps>("MaxhqAndroid") : null;

/** The PDF at `url`, filling the space it's given. */
export const PdfPage = ({ url, name, onError }: FilePageProps) => {
	useEffect(() => {
		if (!NativePdf) onError();
	}, [onError]);
	if (!NativePdf) return null;
	return (
		<NativePdf
			accessible
			accessibilityRole="image"
			accessibilityLabel={name}
			source={url}
			style={styles.page}
			onError={(event) => {
				console.warn("Couldn't show a PDF", event.nativeEvent.message);
				onError();
			}}
		/>
	);
};

const styles = StyleSheet.create({
	page: { flex: 1, backgroundColor: color.background },
});
