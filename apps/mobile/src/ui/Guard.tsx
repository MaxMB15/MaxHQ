// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Catches what goes wrong while a screen draws. Without it one bad row ends
// the whole app. In the screen's place it says what happened, with a way
// back and a way to try again. The other screens carry on.

import { useI18n } from "@maxhq/shared/i18n";

import { Component, type ErrorInfo, type ReactNode } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaProvider, useSafeAreaInsets } from "react-native-safe-area-context";

import { color, font, radius, size } from "../theme";
import { Button } from "./Button";
import { copyText } from "./copy";

/** What an error says of itself, or its name when it says nothing. */
const saidBy = (error: unknown): string =>
	error instanceof Error ? error.message || error.name : String(error);

const Broken = ({
	error,
	where,
	onBack,
	onRetry,
}: {
	error: unknown;
	where: string;
	onBack?: () => void;
	onRetry: () => void;
}) => {
	const { t } = useI18n();
	const insets = useSafeAreaInsets();
	const said = saidBy(error);
	return (
		<ScrollView
			style={styles.screen}
			contentContainerStyle={[
				styles.content,
				{ paddingTop: insets.top + 24, paddingBottom: insets.bottom + 24 },
			]}
		>
			<Text accessibilityRole="header" style={styles.title}>
				{onBack ? t("This screen ran into a problem") : t("MaxHQ ran into a problem")}
			</Text>
			<Text style={styles.body}>
				{t("Your agents keep working. This is what went wrong, for a report:")}
			</Text>
			<Text selectable style={styles.said}>
				{said}
			</Text>
			<View style={styles.buttons}>
				{onBack ? (
					<Button label={t("Go back")} tone="primary" grow={1} onPress={onBack} />
				) : null}
				<Button
					label={t("Try again")}
					tone={onBack ? "secondary" : "primary"}
					grow={1}
					onPress={onRetry}
				/>
			</View>
			<Button
				label={t("Copy the details")}
				tone="link"
				onPress={() => copyText(`${said}\n${where.trim()}`)}
			/>
		</ScrollView>
	);
};

type State = { readonly failed: { readonly error: unknown } | null; readonly where: string };

export class Guard extends Component<
	{
		/** Leaves the screen, for one that has another under it. */
		readonly onBack?: () => void;
		readonly children: ReactNode;
	},
	State
> {
	override state: State = { failed: null, where: "" };

	static getDerivedStateFromError(error: unknown): Partial<State> {
		return { failed: { error } };
	}

	override componentDidCatch(_error: unknown, { componentStack }: ErrorInfo) {
		this.setState({ where: componentStack ?? "" });
	}

	override render() {
		const { failed, where } = this.state;
		if (!failed) return this.props.children;
		return (
			// The app's own guard is outside the app's provider.
			<SafeAreaProvider>
				<Broken
					error={failed.error}
					where={where}
					onBack={this.props.onBack}
					onRetry={() => this.setState({ failed: null, where: "" })}
				/>
			</SafeAreaProvider>
		);
	}
}

const styles = StyleSheet.create({
	screen: { flex: 1, backgroundColor: color.background },
	content: { paddingHorizontal: 16, gap: 12 },
	title: { color: color.foregroundStrong, fontSize: size.heading, fontWeight: "700" },
	body: { color: color.secondaryForeground, fontSize: size.small, lineHeight: 19 },
	said: {
		padding: 12,
		borderRadius: radius.md,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: color.border,
		backgroundColor: color.subpanel,
		color: color.foreground,
		fontFamily: font.mono,
		fontSize: size.meta,
	},
	buttons: { flexDirection: "row", gap: 10 },
});
