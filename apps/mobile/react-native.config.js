// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// @ts-check
// Pinch-zoom on Android runs on gesture-handler and Reanimated, since Android's
// ScrollView can't zoom. The iPhone zooms with its own ScrollView and imports
// neither, so they stay out of the iOS build: no extra pods, no codegen.

const androidOnly = { platforms: { ios: null } };

module.exports = {
	dependencies: {
		"react-native-gesture-handler": androidOnly,
		"react-native-reanimated": androidOnly,
		"react-native-worklets": androidOnly,
	},
};
