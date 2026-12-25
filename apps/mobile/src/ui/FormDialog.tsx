// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A small form over a dimmed screen: a card in the middle, or a sheet from
// the bottom. It keeps clear of the keyboard, and Android's back closes it.

import type { ReactNode } from "react";
import { KeyboardAvoidingView, Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { color, radius, size } from "../theme";

export const FormDialog = ({
	open,
	sheet = false,
	title,
	note,
	gap = 14,
	tapCloses = sheet,
	onShow,
	onClose,
	children,
}: {
	open: boolean;
	/** Whether it comes from the bottom rather than sitting in the middle. */
	sheet?: boolean;
	title: string;
	/** What it's for, under the title. */
	note?: ReactNode;
	/** The space between its parts. */
	gap?: number;
	/** Whether a tap outside closes it, as it does on a sheet. */
	tapCloses?: boolean;
	onShow?: () => void;
	onClose: () => void;
	/**
	 * The form. Pass null while it's closed for one that starts fresh each
	 * time, and the card goes with it.
	 */
	children: ReactNode;
}) => {
	const insets = useSafeAreaInsets();
	return (
		<Modal
			visible={open}
			transparent
			animationType={sheet ? "slide" : "fade"}
			statusBarTranslucent={sheet}
			navigationBarTranslucent={sheet}
			onShow={onShow}
			onRequestClose={onClose}
		>
			<KeyboardAvoidingView
				behavior="padding"
				style={[styles.scrim, sheet ? styles.low : styles.middle]}
			>
				{tapCloses ? (
					<Pressable
						accessible={false}
						style={sheet ? styles.above : StyleSheet.absoluteFill}
						onPress={onClose}
					/>
				) : null}
				{children !== null ? (
					<View
						accessibilityViewIsModal
						onAccessibilityEscape={onClose}
						style={[
							styles.form,
							{ gap },
							sheet
								? [styles.sheet, { paddingBottom: insets.bottom + 12 }]
								: styles.card,
						]}
					>
						<View style={styles.head}>
							<Text style={styles.title} accessibilityRole="header">
								{title}
							</Text>
							{note !== undefined ? <Text style={styles.note}>{note}</Text> : null}
						</View>
						{children}
					</View>
				) : null}
			</KeyboardAvoidingView>
		</Modal>
	);
};

/** The form's buttons, side by side at its end. */
export const FormButtons = ({ children }: { children: ReactNode }) => (
	<View style={styles.buttons}>{children}</View>
);

const styles = StyleSheet.create({
	scrim: { flex: 1, backgroundColor: "rgba(0, 0, 0, 0.55)" },
	middle: { justifyContent: "center", padding: 24 },
	low: { justifyContent: "flex-end" },
	above: { flex: 1 },
	form: {
		padding: 16,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: color.border,
		backgroundColor: color.card,
	},
	card: { borderRadius: radius.lg },
	sheet: { borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg },
	head: { gap: 4 },
	title: { color: color.foregroundStrong, fontSize: size.heading, fontWeight: "600" },
	note: { color: color.mutedForeground, fontSize: size.small },
	buttons: { flexDirection: "row", gap: 10 },
});
