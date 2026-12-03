// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A view a pinch zooms, for pictures, file images and diagrams shown whole.
// This is the iPhone's: its scroll view zooms by itself, and keeps doing so
// as before. Android's scroll view can't zoom, so Zoomable.android.tsx does it
// with gestures instead, behind the same props.

import type { ReactNode } from "react";
import { ScrollView, StyleSheet } from "react-native";

import type { Size } from "./zoom";

export type ZoomableProps = {
	/** The content's size at a zoom of 1. */
	readonly content: Size;
	/** The zoom it starts at, and the least a pinch goes to. */
	readonly least?: number;
	/** The most a pinch zooms to. */
	readonly most: number;
	readonly children: ReactNode;
};

/** `children`, `content` in size, zoomed by a pinch from `least` to `most`. */
export const Zoomable = ({ content, least = 1, most, children }: ZoomableProps) => (
	<ScrollView
		style={styles.fill}
		contentContainerStyle={{ width: content.width, height: content.height }}
		minimumZoomScale={least}
		maximumZoomScale={most}
		zoomScale={least}
		centerContent
		showsHorizontalScrollIndicator={false}
		showsVerticalScrollIndicator={false}
	>
		{children}
	</ScrollView>
);

const styles = StyleSheet.create({
	fill: { flex: 1 },
});
