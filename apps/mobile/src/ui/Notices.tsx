// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The toast and the banner `notify` shows (notice.ts). The toast floats over
// the composer with a check, taps lightly and goes after a moment; the
// banner hangs under the header with a warning sign and a close button and
// stays until it's closed. A screen reader reads both out. Neither takes
// touches away from the screen around it. Mount it once.
//
// On iOS each notice draws in a layer of its own over the whole window
// (FullWindowOverlay), added when it shows, so it lands over any screen or
// sheet presented before it. Android draws it over the app's screens; a
// dialog open at the time stays on top of it.

import { useI18n } from "@maxhq/shared/i18n";

import * as Haptics from "expo-haptics";
import { useCallback, useEffect, useState } from "react";
import {
	AccessibilityInfo,
	Animated,
	Platform,
	Pressable,
	StyleSheet,
	Text,
	View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { FullWindowOverlay } from "react-native-screens";
import { useStore } from "zustand";

import { color, size, tint } from "../theme";
import { Check, TriangleAlert, X } from "./glyphs";
import { useReduceMotion } from "./motion";
import { type Notice, notices, spoken, TOAST_MS, unnotify } from "./notice";

// Where the toast floats over the bottom: clear of the composer, as the
// design has it.
const TOAST_LIFT = 112;
// Where the banner hangs: just under a screen's header.
const BANNER_DROP = 58;

const Shown = ({ notice }: { notice: Notice }) => {
	const { t } = useI18n();
	const insets = useSafeAreaInsets();
	const reduce = useReduceMotion();
	const [shown] = useState(() => new Animated.Value(0));
	const toast = notice.tone === "done";
	const hide = useCallback(
		() =>
			Animated.timing(shown, { toValue: 0, duration: 180, useNativeDriver: true }).start(() =>
				unnotify(notice.id)
			),
		[notice.id, shown]
	);
	useEffect(() => {
		AccessibilityInfo.announceForAccessibility(spoken(notice));
		void (toast
			? Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)
			: Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error));
		Animated.timing(shown, { toValue: 1, duration: 200, useNativeDriver: true }).start();
		if (!toast) return;
		const timer = setTimeout(hide, TOAST_MS);
		return () => clearTimeout(timer);
	}, [hide, notice, shown, toast]);
	const offset = toast ? 12 : -12;
	const motion = {
		opacity: shown,
		transform: [
			{
				translateY: reduce
					? 0
					: shown.interpolate({ inputRange: [0, 1], outputRange: [offset, 0] }),
			},
		],
	};
	if (toast)
		return (
			<View
				pointerEvents="none"
				style={[styles.toastPlace, { bottom: insets.bottom + TOAST_LIFT }]}
			>
				<Animated.View
					style={[styles.toast, notice.detail ? styles.toastTall : null, motion]}
				>
					<View style={styles.ok}>
						<Check size={13} strokeWidth={3} color={color.ready} />
					</View>
					<View style={styles.toastWords}>
						<Text numberOfLines={2} style={styles.toastText}>
							{notice.text}
						</Text>
						{notice.detail ? (
							<Text numberOfLines={3} style={styles.toastDetail}>
								{notice.detail}
							</Text>
						) : null}
					</View>
				</Animated.View>
			</View>
		);
	return (
		<Animated.View style={[styles.banner, { top: insets.top + BANNER_DROP }, motion]}>
			<TriangleAlert size={18} strokeWidth={1.9} color={color.destructive} />
			<View style={styles.bannerWords}>
				<Text style={styles.bannerTitle}>{notice.text}</Text>
				{notice.detail ? <Text style={styles.bannerDetail}>{notice.detail}</Text> : null}
			</View>
			<Pressable
				accessibilityRole="button"
				accessibilityLabel={t("Close")}
				hitSlop={12}
				onPress={hide}
				style={styles.close}
			>
				<X size={15} strokeWidth={2.4} color={color.mutedForeground} />
			</Pressable>
		</Animated.View>
	);
};

/** The notice, while one shows. */
export const Notices = () => {
	const notice = useStore(notices, (s) => s.notice);
	if (!notice) return null;
	const shown = (
		<View key={notice.id} pointerEvents="box-none" style={StyleSheet.absoluteFill}>
			<Shown notice={notice} />
		</View>
	);
	return Platform.OS === "ios" ? (
		// A layer per notice, so a newer one lands over anything presented since.
		<FullWindowOverlay key={notice.id} unstable_accessibilityContainerViewIsModal={false}>
			{shown}
		</FullWindowOverlay>
	) : (
		shown
	);
};

const styles = StyleSheet.create({
	toastPlace: { position: "absolute", left: 16, right: 16, alignItems: "center" },
	toast: {
		flexDirection: "row",
		alignItems: "center",
		gap: 9,
		maxWidth: "100%",
		paddingVertical: 10,
		paddingLeft: 12,
		paddingRight: 18,
		borderRadius: 999,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: color.input,
		backgroundColor: color.accent,
		shadowColor: "#000",
		shadowOpacity: 0.45,
		shadowRadius: 15,
		shadowOffset: { width: 0, height: 10 },
		elevation: 8,
	},
	toastTall: { alignItems: "flex-start", borderRadius: 20 },
	ok: {
		width: 22,
		height: 22,
		borderRadius: 11,
		alignItems: "center",
		justifyContent: "center",
		backgroundColor: tint(color.ready, 0.18),
	},
	toastWords: { flexShrink: 1 },
	toastText: { color: color.foreground, fontSize: size.body },
	toastDetail: {
		marginTop: 2,
		color: color.mutedForeground,
		fontSize: size.small,
		lineHeight: 18,
	},
	banner: {
		position: "absolute",
		left: 12,
		right: 12,
		flexDirection: "row",
		alignItems: "flex-start",
		gap: 11,
		paddingVertical: 13,
		paddingLeft: 14,
		paddingRight: 12,
		borderRadius: 18,
		borderWidth: 1,
		borderColor: tint(color.destructive, 0.35),
		backgroundColor: color.card,
		shadowColor: "#000",
		shadowOpacity: 0.45,
		shadowRadius: 15,
		shadowOffset: { width: 0, height: 10 },
		elevation: 8,
	},
	bannerWords: { flex: 1, minWidth: 0 },
	bannerTitle: { color: color.foregroundStrong, fontSize: size.body, fontWeight: "600" },
	bannerDetail: { marginTop: 2, color: color.errorText, fontSize: size.small, lineHeight: 18 },
	close: { paddingTop: 1 },
});
