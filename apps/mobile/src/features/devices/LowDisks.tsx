// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The disks of a device that run short of space, on its page, which a push
// about one opens: how much is free, what that means, and where to make
// room. The list of what can go is only on a computer.

import { StyleSheet, Text, View } from "react-native";

import type { LowDisk } from "@maxhq/shared/bindings";
import { useI18n } from "@maxhq/shared/i18n";
import { lowDiskHelp, lowDiskText } from "@maxhq/shared/notices/low-disk";

import { color, radius, size, tint } from "../../theme";

export const LowDisks = ({ disks }: { disks: readonly LowDisk[] }) => {
	const { t } = useI18n();
	return disks.map((disk) => {
		const tone = disk.level === "full" ? color.error : color.connecting;
		return (
			<View
				key={disk.at ?? ""}
				accessibilityRole="summary"
				accessibilityLabel={t("Disk space")}
				style={[
					styles.box,
					{ borderColor: tint(tone, 0.4), backgroundColor: tint(tone, 0.08) },
				]}
			>
				<Text
					style={[
						styles.title,
						{ color: disk.level === "full" ? color.errorText : color.connectingText },
					]}
				>
					{lowDiskText(disk)}
				</Text>
				<Text style={styles.body}>
					{disk.at ? `${disk.at}. ` : ""}
					{lowDiskHelp(disk.level)}{" "}
					{t("On your computer, Finished work in its settings shows what can go.")}
				</Text>
			</View>
		);
	});
};

const styles = StyleSheet.create({
	box: {
		gap: 3,
		borderRadius: radius.lg,
		borderWidth: 1,
		paddingHorizontal: 14,
		paddingVertical: 12,
	},
	title: { fontSize: size.small, fontWeight: "700" },
	body: { color: color.secondaryForeground, fontSize: size.meta, lineHeight: 17 },
});
