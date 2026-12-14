// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// One login's page, as the desktop's Settings has one for each: Claude,
// Codex and Cursor in workspaces, the GitHub App, the GitLab sign-ins, and
// phone and Android pushes. Opened
// for one device, such as from Sign in again on its error, the page puts
// what that device holds first. OpenRouter has no page here: its sign-in
// waits for a browser on the Mac, and its key goes in a form there.

import { useI18n } from "@maxhq/shared/i18n";

import { ScrollView, StyleSheet, Text } from "react-native";

import type { DeviceId } from "@maxhq/shared/bindings";

import type { ScreenProps } from "../../navigation";
import { color, size } from "../../theme";
import { ConnectionBanner } from "../../ui/ConnectionBanner";
import { Header } from "../../ui/Header";
import { KeyboardScreen } from "../../ui/KeyboardScreen";
import { ApnsLogin } from "./login-apns";
import { ClaudeLogin } from "./login-claude";
import { CodexLogin } from "./login-codex";
import { CursorLogin } from "./login-cursor";
import { FcmLogin } from "./login-fcm";
import { GithubLogin } from "./login-github";
import { GitlabLogin } from "./login-gitlab";
import { hintOf, type SignInPage, stepsOf } from "./sign-in-pages";

const Page = ({ login, device }: { login: SignInPage; device?: DeviceId }) => {
	switch (login) {
		case "claude":
			return <ClaudeLogin device={device} />;
		case "codex":
			return <CodexLogin device={device} />;
		case "cursor":
			return <CursorLogin device={device} />;
		case "github":
			return <GithubLogin device={device} />;
		case "gitlab":
			return <GitlabLogin device={device} />;
		case "apns":
			return <ApnsLogin device={device} />;
		case "fcm":
			return <FcmLogin device={device} />;
	}
};

export const SignInScreen = ({ navigation, route }: ScreenProps<"SignIn">) => {
	const { t } = useI18n();
	const { login, device } = route.params;
	return (
		<KeyboardScreen style={styles.screen}>
			<Header
				title={stepsOf(login).title}
				back={{ label: t("Back"), onPress: () => navigation.goBack() }}
			/>
			<ConnectionBanner />
			<ScrollView
				contentContainerStyle={styles.content}
				keyboardShouldPersistTaps="handled"
				keyboardDismissMode="on-drag"
				automaticallyAdjustKeyboardInsets
			>
				<Text style={styles.hint}>{hintOf(login)}</Text>
				<Page login={login} device={device} />
			</ScrollView>
		</KeyboardScreen>
	);
};

const styles = StyleSheet.create({
	screen: { flex: 1, backgroundColor: color.background },
	content: { padding: 14, gap: 14, paddingBottom: 40 },
	hint: { color: color.mutedForeground, fontSize: size.small, paddingHorizontal: 2 },
});
