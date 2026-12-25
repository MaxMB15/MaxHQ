// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What a tap on a push about new commits opens. The push names no
// repository, so this finds the PR it's about in what the devices
// published, and goes on to it. Until its device is heard from, it says so.

import { useI18n } from "@maxhq/shared/i18n";

import { useEffect } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";

import { pullOfWait } from "@maxhq/shared/pulls/waits";

import type { ScreenProps } from "../../navigation";
import { useView } from "../../services";
import { color, size } from "../../theme";
import { Button } from "../../ui/Button";
import { Header } from "../../ui/Header";
import { pullRoute } from "./pulls";

export const MergeWaitScreen = ({ navigation, route }: ScreenProps<"MergeWait">) => {
	const { t } = useI18n();
	const wait = useView((s) => s.view.tables.merge_wait.get(route.params.wait));
	useEffect(() => {
		if (wait) navigation.replace("Pull", pullRoute(pullOfWait(wait)));
	}, [navigation, wait]);
	return (
		<View style={styles.screen}>
			<Header
				title={t("Pull request")}
				back={{ label: t("Back"), onPress: () => navigation.goBack() }}
			/>
			<ScrollView contentContainerStyle={styles.content}>
				<Text style={styles.body}>
					{t(
						"Looking for the pull request. Its device may not be connected yet, or you've dealt with it already."
					)}
				</Text>
				<Button
					label={t("Pull requests")}
					onPress={() => navigation.replace("Pulls", undefined)}
				/>
			</ScrollView>
		</View>
	);
};

const styles = StyleSheet.create({
	screen: { flex: 1, backgroundColor: color.background },
	content: { padding: 14, gap: 18 },
	body: { color: color.secondaryForeground, fontSize: size.small, lineHeight: 19 },
});
