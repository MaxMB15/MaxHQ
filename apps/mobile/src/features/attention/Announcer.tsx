// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What a screen reader says of the agents while the app is on screen: that
// one finished, failed or waits on you, once each, and for the agent on
// screen how its reply starts. Nothing shows. Mounted once.

import { useEffect } from "react";
import { AccessibilityInfo, AppState } from "react-native";

import { watchNews } from "@maxhq/shared/view/news";

import { shownAgent } from "../../push/PushSetup";
import { useServices } from "../../services";

export const Announcer = () => {
	const { source, view } = useServices();
	useEffect(
		() =>
			watchNews({
				source,
				view,
				front: shownAgent,
				say: (lines) => {
					if (AppState.currentState !== "active") return;
					for (const line of lines)
						AccessibilityInfo.announceForAccessibilityWithOptions(line, {
							queue: true,
						});
				},
			}),
		[source, view]
	);
	return null;
};
