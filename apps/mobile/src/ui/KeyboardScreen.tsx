// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import type { ReactNode } from "react";
import { KeyboardAvoidingView, type StyleProp, View, type ViewStyle } from "react-native";

import { platform } from "../platform";

/**
 * A screen with fields that leaves room for the keyboard. Android draws edge
 * to edge, so the keyboard no longer shrinks the window: the screen pads
 * itself, as the agent screen does, and its scroll view keeps the focused
 * field in sight. iOS stays a plain view; its scroll views move fields clear
 * through automaticallyAdjustKeyboardInsets.
 */
export const KeyboardScreen = ({
	style,
	children,
}: {
	style?: StyleProp<ViewStyle>;
	children: ReactNode;
}) =>
	platform.padsForKeyboard ? (
		<KeyboardAvoidingView style={style} behavior="padding">
			{children}
		</KeyboardAvoidingView>
	) : (
		<View style={style}>{children}</View>
	);
