// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { type ReactNode, type RefObject, useRef } from "react";
import {
	type ScrollResponderType,
	type StyleProp,
	TextInput,
	View,
	type ViewInstance,
	type ViewStyle,
} from "react-native";

import { offsetToShow } from "./in-sight";

/** A list or a scroll view. */
type Scrolls = { readonly getScrollResponder: () => ScrollResponderType | null | undefined };

/**
 * The frame of a list whose cards have fields, such as the reason on a
 * prompt. The screen makes the list shorter for the keyboard, and this then
 * scrolls the field you type in back into sight. A list with
 * automaticallyAdjustKeyboardInsets counts on nothing sitting between it and
 * the keyboard, as the dispatcher's box does.
 */
export const FieldInSight = ({
	list,
	style,
	children,
}: {
	list: RefObject<Scrolls | null>;
	style?: StyleProp<ViewStyle>;
	children: ReactNode;
}) => {
	const frame = useRef<ViewInstance>(null);
	// Whether the field you type in is one of the list's.
	const typing = useRef(false);
	const find = () => {
		const field = typing.current ? TextInput.State.currentlyFocusedInput() : undefined;
		const scroller = list.current?.getScrollResponder();
		const content = scroller?.getInnerViewRef();
		if (!field || !scroller || !content) return;
		frame.current?.measureInWindow((_x, top, _width, height) =>
			content.measureInWindow((_cx, start) =>
				field.measureInWindow((_fx, y, _fw, tall) => {
					const to = offsetToShow({ top, height }, start, { top: y, height: tall });
					if (to !== null) scroller.scrollTo({ y: to, animated: true });
				})
			)
		);
	};
	// In the next frame the field has the focus, and a list that follows its
	// end has scrolled there.
	const show = () => requestAnimationFrame(find);
	return (
		<View
			ref={frame}
			style={style}
			onFocusCapture={() => {
				typing.current = true;
				show();
			}}
			onBlurCapture={() => {
				typing.current = false;
			}}
			// The keyboard came up.
			onLayout={show}
		>
			{children}
		</View>
	);
};
