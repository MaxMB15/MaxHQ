// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Android's view a pinch zooms, behind the same props as the iPhone's
// (Zoomable.tsx). Android's scroll view can't zoom, so the content sits in the
// middle at its own size and gesture-handler and Reanimated scale and move it
// on the UI thread: a pinch zooms about the fingers, one finger pans once it's
// larger than the view and a fling carries on, and a double tap zooms in on
// the spot or back out. The arithmetic is in zoom.ts.

import { useEffect } from "react";
import { StyleSheet, View } from "react-native";
import {
	GestureDetector,
	GestureHandlerRootView,
	usePanGesture,
	usePinchGesture,
	useSimultaneousGestures,
	useTapGesture,
} from "react-native-gesture-handler";
import Animated, {
	cancelAnimation,
	useAnimatedStyle,
	useSharedValue,
	withDecay,
	withTiming,
} from "react-native-reanimated";

import type { ZoomableProps } from "./Zoomable";
import { clampShift, pinchZoom, reach, settleZoom, shiftAbout, type Size, tapZoom } from "./zoom";

/** `children`, `content` in size, zoomed by a pinch from `least` to `most`. */
export const Zoomable = ({ content, least = 1, most, children }: ZoomableProps) => {
	const view = useSharedValue<Size>({ width: 0, height: 0 });
	const zoom = useSharedValue(least);
	const x = useSharedValue(0);
	const y = useSharedValue(0);
	// Where a pinch started: the zoom its scale multiplies, the zoom and shift
	// it anchors to, and the fingers' middle. The last middle is where it
	// springs back about.
	const pinchStart = useSharedValue({ base: least, zoom: least, x: 0, y: 0, fx: 0, fy: 0 });
	const focal = useSharedValue({ x: 0, y: 0 });
	const panStart = useSharedValue({ x: 0, y: 0 });

	// A new size, as when the phone turns, starts over, fitted.
	useEffect(() => {
		zoom.set(least);
		x.set(0);
		y.set(0);
	}, [least, content.width, content.height, zoom, x, y]);

	// Animates to `target`, keeping the point at `fx`, `fy` from the view's
	// middle in place, as far as the content still covers the view.
	const settle = (target: number, fx: number, fy: number) => {
		"worklet";
		const { width, height } = view.get();
		const toX = clampShift(
			shiftAbout(x.get(), zoom.get(), target, fx, fx),
			content.width,
			target,
			width
		);
		const toY = clampShift(
			shiftAbout(y.get(), zoom.get(), target, fy, fy),
			content.height,
			target,
			height
		);
		zoom.set(withTiming(target));
		x.set(withTiming(toX));
		y.set(withTiming(toY));
	};

	const pinch = usePinchGesture({
		onActivate: (event) => {
			"worklet";
			cancelAnimation(zoom);
			cancelAnimation(x);
			cancelAnimation(y);
			const fx = event.focalX - view.get().width / 2;
			const fy = event.focalY - view.get().height / 2;
			// The scale has moved a little by the time the pinch starts, so the
			// zoom carries on from here rather than jumping.
			pinchStart.set({
				base: zoom.get() / event.scale,
				zoom: zoom.get(),
				x: x.get(),
				y: y.get(),
				fx,
				fy,
			});
			focal.set({ x: fx, y: fy });
		},
		onUpdate: (event) => {
			"worklet";
			const start = pinchStart.get();
			const fx = event.focalX - view.get().width / 2;
			const fy = event.focalY - view.get().height / 2;
			const next = pinchZoom(start.base * event.scale, least, most);
			zoom.set(next);
			x.set(shiftAbout(start.x, start.zoom, next, start.fx, fx));
			y.set(shiftAbout(start.y, start.zoom, next, start.fy, fy));
			focal.set({ x: fx, y: fy });
		},
		onDeactivate: () => {
			"worklet";
			settle(settleZoom(zoom.get(), least, most), focal.get().x, focal.get().y);
		},
	});

	// One finger only: two are a pinch, which moves the content itself.
	const pan = usePanGesture({
		maxPointers: 1,
		onActivate: (event) => {
			"worklet";
			cancelAnimation(x);
			cancelAnimation(y);
			panStart.set({ x: x.get() - event.translationX, y: y.get() - event.translationY });
		},
		onUpdate: (event) => {
			"worklet";
			const { width, height } = view.get();
			x.set(
				clampShift(panStart.get().x + event.translationX, content.width, zoom.get(), width)
			);
			y.set(
				clampShift(
					panStart.get().y + event.translationY,
					content.height,
					zoom.get(),
					height
				)
			);
		},
		onDeactivate: (event) => {
			"worklet";
			if (event.canceled) return;
			const { width, height } = view.get();
			const reachX = reach(content.width, zoom.get(), width);
			const reachY = reach(content.height, zoom.get(), height);
			x.set(withDecay({ velocity: event.velocityX, clamp: [-reachX, reachX] }));
			y.set(withDecay({ velocity: event.velocityY, clamp: [-reachY, reachY] }));
		},
	});

	const doubleTap = useTapGesture({
		numberOfTaps: 2,
		onActivate: (event) => {
			"worklet";
			const fx = event.x - view.get().width / 2;
			const fy = event.y - view.get().height / 2;
			settle(tapZoom(zoom.get(), least, most), fx, fy);
		},
	});

	const gestures = useSimultaneousGestures(pinch, pan, doubleTap);

	const moved = useAnimatedStyle(() => ({
		transform: [{ translateX: x.get() }, { translateY: y.get() }, { scale: zoom.get() }],
	}));

	return (
		<GestureHandlerRootView style={styles.fill}>
			<GestureDetector gesture={gestures}>
				<View
					collapsable={false}
					style={styles.view}
					onLayout={(event) => {
						const { width, height } = event.nativeEvent.layout;
						view.set({ width, height });
					}}
				>
					<Animated.View
						style={[{ width: content.width, height: content.height }, moved]}
					>
						{children}
					</Animated.View>
				</View>
			</GestureDetector>
		</GestureHandlerRootView>
	);
};

const styles = StyleSheet.create({
	fill: { flex: 1 },
	view: { flex: 1, alignItems: "center", justifyContent: "center", overflow: "hidden" },
});
