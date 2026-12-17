// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Text with the words a search found marked, as the desktop's command
// palette shows its matches. It goes inside a Text.

import { StyleSheet, Text } from "react-native";

import type { ExcerptSpan } from "@maxhq/shared/bindings";

import { color } from "../theme";

/** The spans, the ones that matched marked. */
export const Marked = ({ spans }: { spans: readonly ExcerptSpan[] }) =>
	spans.map((span, at) =>
		span.hit ? (
			<Text key={at} style={styles.hit}>
				{span.text}
			</Text>
		) : (
			span.text
		)
	);

const styles = StyleSheet.create({
	hit: { color: color.findMatchText, backgroundColor: color.findMatchBg },
});
