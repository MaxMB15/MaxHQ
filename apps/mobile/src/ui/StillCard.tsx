// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { useEffect, useState } from "react";
import { type LayoutChangeEvent, View, type ViewProps } from "react-native";

import { createStill } from "./still";

/**
 * A view for a card whose buttons decide something, which takes no taps for
 * half a second after it shows or moves. A swipe that starts on it scrolls
 * the list all the same.
 */
export const StillCard = ({ onLayout, children, ...props }: Omit<ViewProps, "pointerEvents">) => {
	const [still, setStill] = useState(false);
	const [place] = useState(() => createStill(setStill));
	useEffect(() => place.stop, [place]);
	return (
		<View
			{...props}
			// Kept a view of its own either way, or a field in it would lose the keyboard.
			collapsable={false}
			pointerEvents={still ? "auto" : "none"}
			onLayout={(event: LayoutChangeEvent) => {
				place.laid(event.nativeEvent.layout.y);
				onLayout?.(event);
			}}
		>
			{children}
		</View>
	);
};
